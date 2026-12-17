import { TypedEmitter } from "tiny-typed-emitter";
import { DAVESession as DaveySession } from '@snazzah/davey';
import { DavePrepareEpochData, DavePrepareTransitionData, SILENCE_FRAME } from "./payload";

const TRANSITION_EXPIRY = 10;

export type TransitionResult = {
	success: boolean;
	transitionId: number;
}

export interface DaveSessionEvents {
  keyPackage(message: Buffer): void;
  invalidateTransition(transitionId: number): void
}

export class DaveSession extends TypedEmitter<DaveSessionEvents> {
  #protocolVersion: number;

  #userId: string;

  #channelId: string;

  #session?: DaveySession;

  #pendingTransitions = new Map<number, number>();

  #downgraded: boolean;

  reinitializing = false;

  lastTransitionId?: number;

  constructor(protocolVersion: number, userId: string, channelId: string,) {
    super();

    this.#protocolVersion = protocolVersion;
    this.#userId = userId;
    this.#channelId = channelId;
    this.#downgraded = protocolVersion === 0;
  }

  get #available() {
    return this.#protocolVersion !== 0 && !this.#downgraded;
  }

	public destroy() {
		try {
			this.#session?.reset();
		} catch {

    }
	}

  reinit() {
    this.#pendingTransitions.clear();

    if (this.#protocolVersion > 0) {
      if (this.#session) {
        this.#session.reinit(this.#protocolVersion, this.#userId, this.#channelId);
      } else {
        this.#session = new DaveySession(this.#protocolVersion, this.#userId, this.#channelId);
      }

      // When upgrading, unencrypted packets are still sent until the transition is executed
      if (this.#downgraded) {
        this.#session.setPassthroughMode(true);
      }

      this.emit('keyPackage', this.#session.getSerializedKeyPackage());

      return;
    }

    if (this.#session) {
      this.#session.reset();
      this.#session.setPassthroughMode(true);
    }
  }

	setExternalSender(externalSender: Buffer) {
		if (!this.#session) {
      throw new Error('No session available');
    }

		this.#session.setExternalSender(externalSender);
	}

  prepareEpoch(data: DavePrepareEpochData) {
    if (data.epoch === 1) {
      // a new MLS group is being created

      this.#protocolVersion = data.protocol_version;
      this.reinit();
    }
  }

  prepareTransition(data: DavePrepareTransitionData) {
    this.#pendingTransitions.set(data.transition_id, data.protocol_version);

    try {
      this.#session?.prepareTransition(data.transition_id, data.protocol_version);
    } catch {
      return false;
    }

    if (data.protocol_version === 0) {
      this.#session?.setPassthroughMode(true);
    }

    // The transition of ID 0 is for (re)initialization, it is executed at once
    if (data.transition_id === 0) {
      this.executeTransition(data.transition_id);
    } else {
      return true;
    }

    return false;
  }

  executeTransition(transitionId: number) {
    if (!this.#pendingTransitions.has(transitionId)) {
      return false;
    }

    // ID 0 is already executed by davey
    if (transitionId !== 0) {
      try {
        if (!this.#session?.executeTransition(transitionId)) {
          this.#pendingTransitions.delete(transitionId);
          return false;
        }
      } catch {
        this.#pendingTransitions.delete(transitionId);
        return false;
      }
    }

    const oldVersion = this.#protocolVersion;
    this.#protocolVersion = this.#pendingTransitions.get(transitionId)!;

    if (oldVersion !== this.#protocolVersion && this.#protocolVersion === 0) {
      this.#downgraded = true;
    } else if (transitionId > 0 && this.#downgraded) {
      this.#downgraded = false;
      this.#session?.setPassthroughMode(false, TRANSITION_EXPIRY);
    }

    this.reinitializing = false;
    this.lastTransitionId = transitionId;

		this.#pendingTransitions.delete(transitionId);
		return true;
  }

  /**
   * @returns The encrypted packet, or `null` when there is no key yet and the packet must be dropped
   */
  encrypt(packet: Buffer) {
    if (!this.#available || !this.#session?.ready || packet.equals(SILENCE_FRAME)) {
      return packet;
    }

    // After a welcome there is no key until the transition is executed, drop the frames until then
    if (!this.#session.canEncrypt) {
      return null;
    }

    return this.#session.encryptOpus(packet);
  }

	recoverFromInvalidTransition(transitionId: number) {
		if (this.reinitializing) {
      return;
    }

		this.reinitializing = true;
    this.emit('invalidateTransition', transitionId);
		this.reinit();
	}

	processProposals(payload: Buffer, connectedClients: Set<string>): Buffer | undefined {
		if (!this.#session) {
      throw new Error('No session available');
    }

		const optype = payload.readUInt8(0) as 0 | 1;
		const { commit, welcome } = this.#session.processProposals(
			optype,
			payload.subarray(1),
			[...connectedClients, this.#userId],
		);

		if (!commit) {
      return;
    }

		return welcome ? Buffer.concat([commit, welcome]) : commit;
	}

	processCommit(payload: Buffer): TransitionResult {
		if (!this.#session) {
      throw new Error('No session available');
    }

		const transitionId = payload.readUInt16BE(0);
		try {
			if (!this.#session.processCommit(payload.subarray(2))) {
				// ignored commit, nothing to transition to
				return { transitionId, success: false };
			}

			this.#session.prepareTransition(transitionId, this.#session.protocolVersion);
			if (transitionId === 0) {
				this.reinitializing = false;
				this.lastTransitionId = transitionId;
			} else {
        this.#pendingTransitions.set(transitionId, this.#protocolVersion);
			}

			return { transitionId, success: true };
		} catch (error) {
			this.recoverFromInvalidTransition(transitionId);
			return { transitionId, success: false };
		}
	}

	processWelcome(payload: Buffer, connectedClients: Set<string>): TransitionResult {
		if (!this.#session) {
      throw new Error('No session available');
    }

		const transitionId = payload.readUInt16BE(0);
		try {
			// The roster of a welcome includes ourselves
			this.#session.processWelcome(payload.subarray(2), [...connectedClients, this.#userId]);
			this.#session.prepareTransition(transitionId, this.#session.protocolVersion);
			if (transitionId === 0) {
				this.reinitializing = false;
				this.lastTransitionId = transitionId;
			} else {
				this.#pendingTransitions.set(transitionId, this.#protocolVersion);
			}

			return { transitionId, success: true };
		} catch (error) {
			this.recoverFromInvalidTransition(transitionId);
			return { transitionId, success: false };
		}
	}
}

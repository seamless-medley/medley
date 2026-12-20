import { propertyDescriptorOf } from "@seamless-medley/utils";
import type { WithoutEvents } from "@seamless-medley/remote";

type StubCtor<T> = abstract new (...args: any) => WithoutEvents<T>;

export type Stub<T> = {
  readonly StubbedFrom: StubCtor<T>;
  readonly descriptors: Record<'own' | 'proto', ReturnType<typeof propertyDescriptorOf>>;
}

/**
 * A mixin for creating a class that conforms to a remote interface
 *
 * The wrapped class must implement type/interface `T`
 * the implementation could simply be anything as it won't actually be used
 *
 * The point for stubbing is to expose property descriptors at runtime as this wouldn't be possible by using typing alone
 */
export function StubOf<T>(wrapped: StubCtor<T>): Stub<T> {
  const AnyCtor = wrapped as (abstract new () => any);

  const Inst = class extends AnyCtor {

  }

  const name = `StubOf${wrapped.name}`;

  const Stubbed = ({
    [name]: class extends AnyCtor {
      static readonly StubbedFrom = wrapped;

      static get descriptors() {
        return {
          own: propertyDescriptorOf(new Inst),
          proto: propertyDescriptorOf(wrapped.prototype)
        }
      }
    }
  })[name];

  return Stubbed;
}

const symMeta: symbol = (Symbol as any).metadata ?? Symbol.for('Symbol.metadata');

const $RemoteTimeout = Symbol.for("$RemoteTimeout");
const $RemoteTimeoutMembers = Symbol.for("$RemoteTimeoutMembers");

type RemoteTimeoutContext =
  | ClassDecoratorContext
  | ClassMethodDecoratorContext
  | ClassGetterDecoratorContext
  | ClassSetterDecoratorContext
  | ClassFieldDecoratorContext;

export const RemoteTimeout = (n: number = 60_000) => (_value: unknown, context: RemoteTimeoutContext) => {
  const meta = context.metadata as Record<PropertyKey, any>;

  if (context.kind === 'class') {
    meta[$RemoteTimeout] = n;
    return;
  }

  if (!Object.hasOwn(meta, $RemoteTimeoutMembers)) {
    meta[$RemoteTimeoutMembers] = new Map<string | symbol, number>();
  }

  meta[$RemoteTimeoutMembers].set(context.name, n);
}

export function getRemoteTimeout(target: any, prop?: string): number | undefined {
  let member: number | undefined;
  let cls: number | undefined;

  for (let meta = target[symMeta]; meta && meta !== Object.prototype; meta = Object.getPrototypeOf(meta)) {
    if (prop && member === undefined && Object.hasOwn(meta, $RemoteTimeoutMembers)) {
      member = meta[$RemoteTimeoutMembers].get(prop);
    }

    if (cls === undefined && Object.hasOwn(meta, $RemoteTimeout)) {
      cls = meta[$RemoteTimeout];
    }
  }

  return member ?? cls;
}


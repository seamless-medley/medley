import type { PickProp } from "@seamless-medley/remote";
import { GuardPredicate, Socket } from "./types";
import { loggedIn } from "./guards";

const symMeta: symbol = (Symbol as any).metadata ?? Symbol.for('Symbol.metadata');

const $Dependents = Symbol.for("$Dependents");

type DependsOnContext =
  | ClassMethodDecoratorContext
  | ClassGetterDecoratorContext
  | ClassSetterDecoratorContext
  | ClassFieldDecoratorContext;

export function DependsOn<T extends object>(...names: (keyof PickProp<T>)[]): (_value: unknown, context: DependsOnContext) => void {
  return (_value, context) => {
      const meta = context.metadata as Record<PropertyKey, any>;

      if (!Object.hasOwn(meta, $Dependents)) {
        meta[$Dependents] = new Map<string, Set<string | symbol>>();
      }

    for (const name of names) {
      const set = meta[$Dependents].get(name) ?? new Set();
      set.add(context.name);
      meta[$Dependents].set(name, set);
    }
  }
}

export function getDependents(target: any, prop: string): string[] {
  const result = new Set<string>();
  let meta = target.constructor[symMeta];
  while (meta && meta !== Object.prototype) {
    if (Object.hasOwn(meta, $Dependents)) {
      meta[$Dependents].get(prop)?.forEach((d: string | symbol) => typeof d === 'string' && result.add(d));
    }
    meta = Object.getPrototypeOf(meta);
  }

  return [...result];
}

const $PureExpose = Symbol.for("$PureExpose");

export function PureExpose<This extends object, V>(_value: (this: This, value: V) => void, context: ClassSetterDecoratorContext<This, V>) {
  const meta = context.metadata as Record<PropertyKey, any>;

  if (!Object.hasOwn(meta, $PureExpose)) {
    meta[$PureExpose] = new Set<string | symbol>();
  }

  meta[$PureExpose].add(context.name);
}

export function getPureExpose(target: object): (string | symbol)[] {
  const result = new Set<string | symbol>();
  let meta = (target.constructor as any)[symMeta];

  while (meta && meta !== Object.prototype) {
    if (Object.hasOwn(meta, $PureExpose)) {
      meta[$PureExpose].forEach((p: string | symbol) => result.add(p));
    }

    meta = Object.getPrototypeOf(meta);
  }

  return [...result];
}

const $Guard = Symbol.for("$Guard");
const $GuardMembers = Symbol.for("$GuardMembers");

type GuardContext =
  | ClassDecoratorContext
  | ClassMethodDecoratorContext
  | ClassGetterDecoratorContext
  | ClassSetterDecoratorContext
  | ClassFieldDecoratorContext;

export const Guarded = (predicate: GuardPredicate) => (_value: unknown, context: GuardContext) => {
  const meta = context.metadata as Record<PropertyKey, any>;

  if (context.kind === 'class') {
    meta[$Guard] = predicate;
    return;
  }

  if (!Object.hasOwn(meta, $GuardMembers)) {
    meta[$GuardMembers] = new Map<string | symbol, GuardPredicate>();
  }

  meta[$GuardMembers].set(context.name, predicate);
}

export function getGuardingPredicate(target: any, prop?: string): GuardPredicate | undefined {
  let member: GuardPredicate | undefined;
  let cls: GuardPredicate | undefined;

  for (let meta = target[symMeta]; meta && meta !== Object.prototype; meta = Object.getPrototypeOf(meta)) {
    if (prop && !member && Object.hasOwn(meta, $GuardMembers)) {
      member = meta[$GuardMembers].get(prop);
    }

    if (!cls && Object.hasOwn(meta, $Guard)) {
      cls = meta[$Guard];
    }
  }

  return member ?? cls;
}

export async function hasObjectGuardAccess(socket: Socket, instance: object, prop?: string): Promise<boolean> {
  const pred = getGuardingPredicate(instance.constructor, prop);

  if (!pred) {
    return true;
  }

  return pred(socket, instance);
}

export const LoggedIn = Guarded(loggedIn);


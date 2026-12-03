/** One item or a list of them, as options accept. */
export type OneOrMany<T> = T | T[] | undefined;

export function toArray<T>(value: OneOrMany<T>): T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

/**
 * Compares two values that may each be one item or a list, by identity. One
 * item equals a list holding just it, and nothing equals an empty list. It
 * allocates nothing, so comparing on every frame is free of garbage.
 */
export function sameList<T>(a: OneOrMany<T>, b: OneOrMany<T>): boolean {
  const length = lengthOf(a);

  if (length !== lengthOf(b)) {
    return false;
  }

  for (let i = 0; i < length; i++) {
    if (itemAt(a, i) !== itemAt(b, i)) {
      return false;
    }
  }

  return true;
}

function lengthOf<T>(value: OneOrMany<T>): number {
  return value === undefined ? 0 : Array.isArray(value) ? value.length : 1;
}

function itemAt<T>(value: OneOrMany<T>, index: number): T {
  return (Array.isArray(value) ? value[index] : value) as T;
}

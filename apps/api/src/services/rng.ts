export interface Rng {
  random(): number; // Returns float in range [0, 1)
}

export const systemRng: Rng = {
  random: () => Math.random(),
};

/**
 * Deterministic pseudo-random number generator using xorshift32.
 * Used for deterministic testing and reproducible strategy behaviors.
 */
export class SeededRng implements Rng {
  private state: number;

  constructor(seed = 123456789) {
    this.state = seed >>> 0 || 1;
  }

  random(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return (this.state >>> 0) / 4294967296;
  }
}

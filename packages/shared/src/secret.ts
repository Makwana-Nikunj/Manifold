import util from 'node:util';

/**
 * Secret wrapper — wraps sensitive plaintext strings.
 * Redacts itself in toString, toJSON, and util.inspect.
 *
 * Rule R-6: Secrets exist in plaintext only inside the Secret wrapper in memory.
 * They never appear in logs, errors, responses, exports, screenshots, or VITE_* variables.
 */
export class Secret {
  private readonly _value: string;

  constructor(value: string) {
    if (typeof value !== 'string') {
      throw new TypeError('Secret value must be a string');
    }
    this._value = value;
  }

  /**
   * Safely create a Secret instance.
   */
  public static from(value: string): Secret {
    return new Secret(value);
  }

  /**
   * Explicitly unwrap the secret value when required (e.g. for making an upstream HTTP request).
   */
  public unwrap(): string {
    return this._value;
  }

  /**
   * Redacted in string conversions.
   */
  public toString(): string {
    return '[redacted]';
  }

  /**
   * Redacted in JSON serialization.
   */
  public toJSON(): string {
    return '[redacted]';
  }

  /**
   * Redacted in Node.js console / util.inspect.
   */
  public [util.inspect.custom](): string {
    return '[redacted]';
  }
}

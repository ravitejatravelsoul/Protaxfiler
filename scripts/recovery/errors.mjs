/** A refusal with a message that is safe to print; nothing has been partially applied. */
export class RecoveryError extends Error {
  constructor(message) {
    super(message);
    this.name = "RecoveryError";
  }
}

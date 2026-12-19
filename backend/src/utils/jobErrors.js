/**
 * Error indicating a background job failed permanently (e.g. malformed payload, deleted entity,
 * or definitive 4xx external validation error) and must NOT be retried by PG-Boss.
 */
export class NonRetryableJobError extends Error {
  constructor(message, code = "PERMANENT_JOB_FAILURE") {
    super(message);
    this.name = "NonRetryableJobError";
    this.code = code;
    this.isNonRetryable = true;
  }
}

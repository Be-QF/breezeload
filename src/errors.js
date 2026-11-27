/**
 * An error that can be mapped directly onto an HTTP response.
 */
export class ApiError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(statusCode, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

/**
 * A download failure. `fatal` means retrying will not help.
 */
export class DownloadError extends Error {
  /**
   * @param {string} message
   * @param {{fatal?: boolean, httpStatus?: number, code?: string}} [options]
   */
  constructor(message, options = {}) {
    super(message);
    this.name = 'DownloadError';
    this.fatal = Boolean(options.fatal);
    this.httpStatus = options.httpStatus ?? null;
    this.code = options.code ?? 'download_error';
  }
}

/**
 * @param {unknown} err
 * @returns {{statusCode:number, code:string, message:string, details?:Record<string, unknown>}}
 */
export function toApiError(err) {
  if (err instanceof ApiError) {
    return {
      statusCode: err.statusCode,
      code: err.code,
      message: err.message,
      details: err.details,
    };
  }
  if (err instanceof TypeError) {
    return {
      statusCode: 400,
      code: 'bad_request',
      message: err.message,
    };
  }
  return {
    statusCode: 500,
    code: 'internal_error',
    message: err instanceof Error ? err.message : 'Internal server error',
  };
}

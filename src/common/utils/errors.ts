// AppError family (architecture §5.8). AppExceptionFilter turns these into
// { "error": { "code", "message", "details"? } } with the given HTTP status.

export class AppError extends Error {
  constructor(
    readonly code: string,
    readonly httpStatus: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  constructor(code: string, message: string, details?: unknown) {
    super(code, 400, message, details);
  }
}

/** Always the same generic message, so callers learn nothing about which check failed. */
export class AuthError extends AppError {
  constructor(code = 'UNAUTHENTICATED', message = 'Invalid credentials') {
    super(code, 401, message);
  }
}

export class ForbiddenError extends AppError {
  constructor(code: string, message = 'Not allowed') {
    super(code, 403, message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Not found', code = 'NOT_FOUND') {
    super(code, 404, message);
  }
}

export class ConflictError extends AppError {
  constructor(code: string, message: string, details?: unknown) {
    super(code, 409, message, details);
  }
}

export class UnprocessableError extends AppError {
  constructor(code: string, message: string) {
    super(code, 422, message);
  }
}

export class LimitError extends AppError {
  constructor(code: string, message: string) {
    super(code, 429, message);
  }
}

export class SupplierError extends AppError {
  constructor(code: string, message: string) {
    super(code, 502, message);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(code: string, message: string) {
    super(code, 503, message);
  }
}

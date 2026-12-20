/** Errore di conversione con codice stabile e messaggio pensato per l'utente. */
export type ErrorCode =
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'CORRUPT_GZIP'
  | 'NOT_XML'
  | 'XML_MALFORMED'
  | 'NOT_PREMIERE'
  | 'UNSUPPORTED_AFTER_EFFECTS'
  | 'UNSUPPORTED_ZIP'
  | 'ALREADY_FCPXML'
  | 'ALREADY_XMEML'
  | 'UNSUPPORTED_BINARY'
  | 'NO_SEQUENCES'
  | 'PROJECT_STRUCTURE'
  | 'SEQUENCE_NOT_FOUND'
  | 'EXPORT_FAILED';

export class ConversionError extends Error {
  readonly code: ErrorCode;
  /** Suggerimento operativo per l'utente. */
  readonly hint?: string;

  constructor(code: ErrorCode, message: string, hint?: string) {
    super(message);
    this.name = 'ConversionError';
    this.code = code;
    this.hint = hint;
  }
}

export function isConversionError(e: unknown): e is ConversionError {
  return e instanceof ConversionError;
}

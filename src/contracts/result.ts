/**
 * Typed parse-result helpers.
 *
 * Contract parse functions NEVER throw on untrusted input: they return a
 * `ParseResult` whose failure branch carries an `ErrorCode` plus flattened
 * Zod issues, so callers can reply or log without try/catch.
 */
import type { ErrorCode } from './errors';

export type ParseSuccess<T> = { ok: true; value: T };

export type ParseFailure = {
  ok: false;
  /** Wire error code to surface for this failure. */
  code: ErrorCode;
  /** Short human-readable summary. */
  message: string;
  /** Flattened `path: message` strings from schema validation. */
  issues: string[];
};

export type ParseResult<T> = ParseSuccess<T> | ParseFailure;

/** Minimal structural view of a Zod error, to avoid exporting zod types. */
export type SchemaIssues = {
  issues: readonly { path: readonly PropertyKey[]; message: string }[];
};

export function ok<T>(value: T): ParseSuccess<T> {
  return { ok: true, value };
}

export function fail(code: ErrorCode, message: string, issues: string[] = []): ParseFailure {
  return { ok: false, code, message, issues };
}

/** Turn a Zod error into `path: message` strings (root issues use `<root>`). */
export function formatIssues(error: SchemaIssues): string[] {
  return error.issues.map(
    (issue) =>
      `${issue.path.length > 0 ? issue.path.map(String).join('.') : '<root>'}: ${issue.message}`,
  );
}

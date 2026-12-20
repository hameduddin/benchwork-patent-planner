// FeeError (FeeEngine.swift) and the service's message formatting (ProjectDeadlinesServiceImpl.formatFeeError).

export type FeeErrorKind =
  | "unknownEntity"
  | "unknownVariable"
  | "badDivisor"
  | "invalidSchedule"
  | "unknownTrigger"
  | "badDate"
  | "overflow"
  | "missingDate"
  | "unknownStage"
  | "inconsistentDates"
  | "routeConflict"
  | "badRate";

export class FeeError extends Error {
  readonly kind: FeeErrorKind;
  readonly detail: string | number | string[];

  constructor(kind: FeeErrorKind, detail: string | number | string[]) {
    super(`${kind}: ${String(detail)}`);
    this.kind = kind;
    this.detail = detail;
  }

  /** The PTService `invalidParams` message for this error. */
  serviceMessage(): string {
    const d = this.detail;
    switch (this.kind) {
      case "badDate":
        return `${d} is not a valid date (YYYY-MM-DD)`;
      case "inconsistentDates":
      case "routeConflict":
        return String(d);
      case "unknownEntity":
        return `unknown entity '${d}'`;
      case "missingDate":
        return `missing required date: ${d}`;
      case "badRate":
        return `invalid FX rate: ${d}`;
      case "overflow":
        return `numeric overflow in ${d}`;
      case "unknownStage":
        return `unknown renewal stage '${d}'`;
      case "invalidSchedule":
        return `invalid schedule: ${(d as string[]).join("; ")}`;
      case "unknownVariable":
        return `unknown variable '${d}'`;
      case "badDivisor":
        return `invalid divisor ${d}`;
      case "unknownTrigger":
        return `unknown trigger '${d}'`;
    }
  }
}

/** PTService `ServiceError.invalidParams`. */
export class InvalidParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidParamsError";
  }
}

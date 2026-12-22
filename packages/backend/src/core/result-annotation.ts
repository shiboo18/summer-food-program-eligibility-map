import type { AddressVerificationStatus, RowVerification } from "../types/address.js";
import type {
  AreaEligibility,
  EligibilityChecks,
  EligibilityRowResult,
  LocationPrecision,
  RuralDesignation,
} from "../types/eligibility.js";
import type {
  AreaLabel,
  DeliverabilityLabel,
  DeliverabilityText,
  LocationLabel,
  ResultAnnotation,
  RuralLabel,
} from "../types/spreadsheet.js";
import { isTrustedPrecision } from "./run/geocode-quality.js";

const deliverabilityLabels: Record<AddressVerificationStatus, DeliverabilityLabel> = {
  verified: "Valid",
  corrected: "Valid and corrected",
  unverified: "Invalid",
};

const locationLabels: Record<LocationPrecision, LocationLabel> = {
  rooftop: "Exact address",
  street: "Street level",
  postal: "ZIP area",
  locality: "Town area",
  unknown: "Not located",
};

const areaLabels: Record<AreaEligibility, AreaLabel> = {
  eligible: "In Area — Eligible",
  "averaged-eligible": "In Area — Averaged",
  "not-eligible": "Not Eligible",
  unknown: "Not Verified",
};

const areaLabelsApproximate: Record<AreaEligibility, AreaLabel> = {
  eligible: "In Area — Eligible (approximate location)",
  "averaged-eligible": "In Area — Averaged (approximate location)",
  "not-eligible": "Not Eligible (approximate location)",
  unknown: "Not Verified",
};

const ruralLabels: Record<RuralDesignation, RuralLabel> = {
  rural: "Rural",
  "not-rural": "Not Rural",
};

const ruralLabelsApproximate: Record<RuralDesignation, RuralLabel> = {
  rural: "Rural (approximate location)",
  "not-rural": "Not Rural (approximate location)",
};

/**
 * The Address Checks cell. A corrected row names what Smarty changed, e.g.
 * "Valid and corrected: ZIP 48187 → 40831", so the sponsor can see which rows
 * were really fixed and how.
 */
function deliverabilityText(verification: RowVerification): DeliverabilityText {
  const label = deliverabilityLabels[verification.status];
  const corrections = verification.corrections ?? [];
  if (verification.status !== "corrected" || corrections.length === 0) {
    return label;
  }
  return `Valid and corrected: ${corrections.join("; ")}`;
}

/** Return whether Smarty's verdict lets the row go on to the USDA checks. */
export function isDeliverable(status: AddressVerificationStatus): boolean {
  return status === "verified" || status === "corrected";
}

/**
 * Build one row's sponsor-readable result annotation from its Smarty
 * verification and, when the checks ran, its eligibility result.
 *
 * When the placement is too coarse to trust which block group the point fell
 * in, the rural and area verdicts carry "(approximate location)", so the caveat
 * rides on the verdict and not only in the Location column. They read "Not
 * Verified" only when the address was undeliverable or the check produced no
 * result.
 */
export function toResultAnnotation(
  rowNumber: number,
  verification: RowVerification,
  checks: EligibilityChecks,
  eligibility: EligibilityRowResult | undefined,
): ResultAnnotation {
  const deliverable = isDeliverable(verification.status);
  const hasResult = deliverable && eligibility !== undefined;
  const precision = eligibility?.precision ?? "unknown";
  const trusted = isTrustedPrecision(precision);

  const rural: RuralLabel | undefined = checks.rural
    ? hasResult && eligibility?.rural !== undefined
      ? (trusted ? ruralLabels : ruralLabelsApproximate)[eligibility.rural.designation]
      : "Not Verified"
    : undefined;

  const area: AreaLabel | undefined = checks.area
    ? hasResult && eligibility?.area !== undefined
      ? (trusted ? areaLabels : areaLabelsApproximate)[eligibility.area.eligibility]
      : "Not Verified"
    : undefined;

  return {
    rowNumber,
    deliverability: deliverabilityText(verification),
    location: locationLabels[precision],
    ...(verification.standardizedAddress !== undefined
      ? { standardizedAddress: verification.standardizedAddress }
      : {}),
    ...(rural !== undefined ? { rural } : {}),
    ...(area !== undefined ? { area } : {}),
  };
}

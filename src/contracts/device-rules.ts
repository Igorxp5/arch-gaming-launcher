/**
 * Controller device match rules (from `launcher.yaml` `controller.allow` /
 * `controller.deny`).
 *
 * A rule matches on any subset of:
 *   - `name`:   case-insensitive glob against the kernel input device name
 *   - `vendor` + `product`: USB VID/PID, hex — ONLY valid together
 *   - `path`:  case-insensitive glob against the sysfs DEVPATH
 *
 * Fields inside one rule are AND-ed; multiple rules are OR-ed. The accept
 * policy (`isDeviceAccepted`): a `deny` match always wins; otherwise an
 * empty/omitted `allow` list accepts every device (fail-open default), and a
 * non-empty `allow` list ignores devices that match no rule. Ignored devices
 * must be fully invisible to the rest of the system (S05).
 *
 * Glob syntax: `*` matches any run of characters, `?` matches one
 * character; every other character is literal. Matching is case-insensitive.
 */
import { z } from 'zod';

/** Hex VID/PID: `0x045e`, `045e` or a plain number 0..0xffff → number. */
const hexVidPidSchema = z
  .union([
    z.string().regex(/^(0[xX])?[0-9a-fA-F]{1,4}$/, {
      error: 'expected hex VID/PID like "0x045e" or "045e"',
    }),
    z.number().int().min(0).max(0xffff),
  ])
  .transform((value) =>
    typeof value === 'string' ? parseInt(value.replace(/^0[xX]/, ''), 16) : value,
  );

/**
 * One device match rule. Parsed output always has `vendor`/`product`
 * together (or both absent).
 */
export const deviceMatchRuleSchema = z
  .strictObject({
    name: z.string().min(1).optional(),
    vendor: hexVidPidSchema.optional(),
    product: hexVidPidSchema.optional(),
    path: z.string().min(1).optional(),
  })
  .superRefine((rule, ctx) => {
    const hasVendor = rule.vendor !== undefined;
    const hasProduct = rule.product !== undefined;
    if (hasVendor !== hasProduct) {
      ctx.addIssue({
        code: 'custom',
        message: 'vendor and product must be specified together',
        path: [hasVendor ? 'product' : 'vendor'],
      });
    }
    if (!hasVendor && rule.name === undefined && rule.path === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'a rule must specify at least one of name, vendor+product, path',
        path: [],
      });
    }
  });

export type DeviceMatchRule = z.infer<typeof deviceMatchRuleSchema>;

/** A list of rules (used for both `allow` and `deny`). */
export const deviceMatchRulesSchema = z.array(deviceMatchRuleSchema);

/** Identity of an input device as captured by the server before accepting it. */
export type InputDeviceIdentity = {
  /** Kernel input device name (EVIOCGNAME / jsd `name`). */
  name: string;
  /** USB vendor id from the input core (EVIOCGID), null when unknown. */
  vendor: number | null;
  /** USB product id from the input core (EVIOCGID), null when unknown. */
  product: number | null;
  /** sysfs DEVPATH, null when unknown. */
  path: string | null;
};

export type RuleValidationResult =
  | { ok: true; value: DeviceMatchRule }
  | { ok: false; issues: string[] };

/** Validate a single (raw) rule, returning flattened issues on failure. */
export function validateDeviceMatchRule(rule: unknown): RuleValidationResult {
  const parsed = deviceMatchRuleSchema.safeParse(rule);
  if (parsed.success) {
    return { ok: true, value: parsed.data };
  }
  return {
    ok: false,
    issues: parsed.error.issues.map(
      (issue) => `${issue.path.length > 0 ? issue.path.join('.') : '<rule>'}: ${issue.message}`,
    ),
  };
}

/** Escape a glob piece for RegExp embedding, leaving `?` unescaped. */
function escapeGlobPiece(piece: string): string {
  return piece.replace(/[.*+^${}()|[\]\\]/g, '\\$&');
}

/** Compile a glob to an anchored, case-insensitive RegExp. */
function globToRegExp(pattern: string): RegExp {
  const source = pattern
    .split('*')
    .map((piece) => escapeGlobPiece(piece).replace(/\?/g, '[\\s\\S]'))
    .join('[\\s\\S]*');
  return new RegExp(`^${source}$`, 'i');
}

/** Case-insensitive glob match of `pattern` against `value`. */
export function globMatch(pattern: string, value: string): boolean {
  return globToRegExp(pattern).test(value);
}

/** Whether a device matches ONE rule (all present fields must match). */
export function deviceMatchesRule(device: InputDeviceIdentity, rule: DeviceMatchRule): boolean {
  if (rule.name !== undefined && !globMatch(rule.name, device.name)) return false;
  if (rule.vendor !== undefined) {
    // The schema guarantees vendor and product are present together.
    if (device.vendor !== rule.vendor || device.product !== rule.product) return false;
  }
  if (rule.path !== undefined) {
    if (device.path === null || !globMatch(rule.path, device.path)) return false;
  }
  return true;
}

/** Whether a device matches ANY of the rules (empty list → false). */
export function deviceMatchesRules(device: InputDeviceIdentity, rules: readonly DeviceMatchRule[]): boolean {
  return rules.some((rule) => deviceMatchesRule(device, rule));
}

/** Controller allow/deny rule lists as configured in `launcher.yaml`. */
export type ControllerFilterRules = {
  allow: readonly DeviceMatchRule[];
  deny: readonly DeviceMatchRule[];
};

/**
 * Pure accept decision for a device:
 * 1. matches any `deny` rule → false;
 * 2. `allow` empty → true (fail-open);
 * 3. otherwise → matches some `allow` rule.
 */
export function isDeviceAccepted(device: InputDeviceIdentity, rules: ControllerFilterRules): boolean {
  if (deviceMatchesRules(device, rules.deny)) return false;
  if (rules.allow.length === 0) return true;
  return deviceMatchesRules(device, rules.allow);
}

import type { Environment } from '../config/environment.js';
import type { TenantTransaction } from '../infrastructure/database.js';

export interface MfaStatus {
  /** An authenticator app is set up for this account. */
  readonly enrolled: boolean;
  /** This session has passed two-step sign-in. */
  readonly verified: boolean;
  /** This account must use two-step sign-in (role or own choice). */
  readonly required: boolean;
  readonly recoveryCodesLeft: number;
}

/** Two-step state for a session, included in every session response. */
export async function mfaStatusFor(
  transaction: TenantTransaction,
  environment: Environment,
  sessionTokenDigest: string,
): Promise<MfaStatus> {
  const row = (
    await transaction.query<{
      enrolled: boolean;
      verified: boolean;
      required: boolean;
      recovery_codes_left: number;
    }>(
      'SELECT enrolled, verified, required, recovery_codes_left FROM app.mfa_status($1)',
      [sessionTokenDigest],
    )
  ).rows[0];
  const enrolled = row?.enrolled ?? false;
  return {
    enrolled,
    verified: row?.verified ?? false,
    required:
      environment.MFA_ENFORCEMENT === 'required' &&
      (enrolled || (row?.required ?? false)),
    recoveryCodesLeft: row?.recovery_codes_left ?? 0,
  };
}

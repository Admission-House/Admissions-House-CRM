'use client';

import { useAuth } from './auth';
import { useApi } from './use-api';

/**
 * Whether the company has connected a calling provider. Until it has, the phone call buttons are hidden:
 * pressing them could only end in "calling is not set up", which looks broken in front of a client.
 */
export function usePhoneReady(): boolean {
  const { can } = useAuth();
  // Whether a provider is connected does not change with every call, so a call event must not ask again: with many
  // tabs open that was 1,500 requests in 20 minutes (15 Dec 2026).
  return (
    useApi<{ ready: boolean }>(can('call.place') ? '/calls/ready' : null, undefined, { live: false }).data
      ?.ready === true
  );
}

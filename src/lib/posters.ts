import { isElectronEnv } from './api';

const STEAM_APP_URL_RE = /steam\/apps\/(\d+)\//i;

/**
 * Resolves a game's poster image source so Steam official artwork is served from
 * local Steam `appcache/librarycache` / disk cache with zero network delay & offline resilience.
 */
export function resolvePosterUrl(
  rawUrl: string | undefined,
  steamAppId: string | undefined,
  kind: 'hero' | 'header'
): string {
  // Preserve user-uploaded data URLs directly
  if (rawUrl && rawUrl.startsWith('data:')) {
    return rawUrl;
  }

  const detectedAppId =
    steamAppId || (rawUrl ? rawUrl.match(STEAM_APP_URL_RE)?.[1] : undefined);

  if (detectedAppId && /^\d+$/.test(detectedAppId)) {
    return isElectronEnv()
      ? `star-poster://steam/${detectedAppId}/${kind}`
      : `/api/poster/${detectedAppId}/${kind}`;
  }

  return rawUrl || './covers/star-voyager.jpg';
}

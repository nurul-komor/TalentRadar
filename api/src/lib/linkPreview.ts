import { getLinkPreview } from 'link-preview-js'
import dns from 'node:dns/promises'
import net from 'node:net'

export interface LinkPreview {
  url: string
  title: string | null
  description: string | null
  image: string | null
  favicon: string | null
  siteName: string | null
}

// This endpoint fetches an arbitrary user-supplied URL server-side, so it is an
// SSRF surface. Block anything that resolves to a private/loopback/link-local
// range, and only allow http(s). Redirects are re-validated with the same rules.
function isPrivateIp(ip: string): boolean {
  if (net.isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number)
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true // link-local / cloud metadata
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a >= 224) return true // multicast / reserved
    return false
  }
  const lower = ip.toLowerCase()
  if (lower === '::1' || lower === '::') return true
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true // unique local
  if (lower.startsWith('fe80')) return true // link-local
  return false
}

function isBlockedHostname(host: string): boolean {
  const h = host.toLowerCase()
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    return true
  }
  // A literal IP host is checked directly (DNS can't be trusted to resolve it).
  if (net.isIP(h) && isPrivateIp(h)) return true
  return false
}

// Small in-memory cache so repeated loads of the same portfolio don't refetch.
const CACHE_TTL_MS = 60 * 60 * 1000
const cache = new Map<string, { expires: number; value: LinkPreview | null }>()

export async function fetchLinkPreview(rawUrl: string, timeoutMs = 6000): Promise<LinkPreview | null> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (isBlockedHostname(parsed.hostname)) return null

  const key = parsed.toString()
  const cached = cache.get(key)
  if (cached && cached.expires > Date.now()) return cached.value

  // Resolve the host and reject private targets (SSRF guard) before fetching.
  try {
    const addrs = await dns.lookup(parsed.hostname, { all: true })
    if (addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) {
      cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value: null })
      return null
    }
  } catch {
    return null
  }

  let value: LinkPreview | null = null
  try {
    const data = (await getLinkPreview(key, {
      timeout: timeoutMs,
      followRedirects: 'manual',
      handleRedirects: (_baseURL: string, forwardedURL: string) => {
        try {
          const u = new URL(forwardedURL)
          return (
            (u.protocol === 'http:' || u.protocol === 'https:') && !isBlockedHostname(u.hostname)
          )
        } catch {
          return false
        }
      },
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; JobHunterLinkPreview/1.0)' },
    })) as Record<string, unknown>

    const images = Array.isArray(data.images) ? (data.images as string[]) : []
    const favicons = Array.isArray(data.favicons) ? (data.favicons as string[]) : []
    value = {
      url: key,
      title: typeof data.title === 'string' ? data.title : null,
      description: typeof data.description === 'string' ? data.description : null,
      image: images[0] ?? null,
      favicon: favicons[0] ?? null,
      siteName: typeof data.siteName === 'string' ? data.siteName : null,
    }
  } catch {
    value = null
  }

  cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value })
  return value
}

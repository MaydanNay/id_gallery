/*
 * Путь без обратной косой черты и управляющих символов: браузер выбрасывает табуляцию и перевод строки
 * из адреса, поэтому «/\t/evil.com» стал бы «//evil.com» (переход на чужой сайт).
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/
function isPlainPath(value: string) {
  return !value.includes('\\') && !CONTROL.test(value)
}

/** Разрешены только http(s) и локальные пути вида /images/... */
export function isAllowedMediaUrl(value: unknown) {
  const trimmed = String(value ?? '').trim()
  if (!trimmed) return true
  if (trimmed.startsWith('blob:') || trimmed.startsWith('data:')) return false
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return isPlainPath(trimmed)
  }
  return isAllowedHttpUrl(trimmed)
}

/** Только http(s) — для сайтов, embed и внешних ссылок */
export function isAllowedHttpUrl(value: unknown) {
  const trimmed = String(value ?? '').trim()
  if (!trimmed) return true
  try {
    const url = new URL(trimmed)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/** Внутренний путь /… или http(s) */
export function isAllowedLinkUrl(value: unknown) {
  const trimmed = String(value ?? '').trim()
  if (!trimmed) return true
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return isPlainPath(trimmed)
  }
  return isAllowedHttpUrl(trimmed)
}

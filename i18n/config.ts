/**
 * i18n Configuration
 *
 * Defines supported locales and default locale for the application.
 * This config is used by middleware, request handlers, and throughout the app.
 */

/**
 * Supported locales for internationalization
 *
 * Current support: EN, ES, PT, DE, FR, IT, JA (7 languages)
 * Default: English (en)
 */
export const SUPPORTED_LOCALES = ['en', 'es', 'pt', 'de', 'fr', 'it', 'ja'] as const;
export const DEFAULT_LOCALE = 'en' as const;

/**
 * Locale cookie name for persisting user preference
 */
export const LOCALE_COOKIE = 'locale';

export type Locale = (typeof SUPPORTED_LOCALES)[number];

/**
 * Locale configuration object
 * country: ISO 3166-1 alpha-2 country code for flag icons
 */
export const locales = {
  en: { label: 'English', country: 'US' },
  es: { label: 'Español', country: 'ES' },
  pt: { label: 'Português', country: 'BR' },
  de: { label: 'Deutsch', country: 'DE' },
  fr: { label: 'Français', country: 'FR' },
  it: { label: 'Italiano', country: 'IT' },
  ja: { label: '日本語', country: 'JP' },
} as const satisfies Record<Locale, { label: string; country: string }>;

/**
 * Check if a string is a valid supported locale
 */
export function isValidLocale(locale: string): locale is Locale {
  return SUPPORTED_LOCALES.includes(locale as Locale);
}

/**
 * Get locale configuration
 */
export function getLocaleConfig(locale: Locale): { label: string; country: string } {
  return locales[locale];
}

/**
 * Message namespaces that only server components read (via getTranslations).
 * They stay out of NextIntlClientProvider: interactive-tools alone was ~74KB of
 * RSC payload in every page's HTML, which delayed mobile LCP.
 */
export const SERVER_ONLY_NAMESPACES = ['interactive-tools', 'privacy', 'terms'] as const;

export function pickClientMessages<T extends Record<string, unknown>>(messages: T): Partial<T> {
  const clientMessages: Partial<T> = { ...messages };
  for (const ns of SERVER_ONLY_NAMESPACES) delete clientMessages[ns];
  return clientMessages;
}

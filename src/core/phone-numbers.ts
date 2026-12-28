// Phone numbers and the text of an SMS, without any network: writing a number the international way, refusing a country
// you did not allow or a premium-rate number, and counting what an SMS costs. A wrong number here is a stranger called
// in your name, so nothing is guessed: a number that does not fit is refused.
import { locale, t } from './language.ts';

interface Country {
  prefix: string;
  /** What is dialed before a national number, and dropped after the prefix (“0” in France, nothing in Spain). */
  trunk: string;
  /** Digits of a national number, without the trunk. */
  digits: [number, number];
  /** The main ranges billed more than a normal call. The phone provider has its own blocks on top of these. */
  premium: RegExp;
}

export const COUNTRIES: Record<string, Country> = {
  AT: { prefix: '43', trunk: '0', digits: [4, 13], premium: /^9[03]/ },
  BE: { prefix: '32', trunk: '0', digits: [8, 9], premium: /^(90|70)/ },
  CH: { prefix: '41', trunk: '0', digits: [9, 9], premium: /^90/ },
  DE: { prefix: '49', trunk: '0', digits: [5, 13], premium: /^(900|137|180)/ },
  ES: { prefix: '34', trunk: '', digits: [9, 9], premium: /^(80[367]|90[57])/ },
  FR: { prefix: '33', trunk: '0', digits: [9, 9], premium: /^8[129]/ },
  GB: { prefix: '44', trunk: '0', digits: [9, 10], premium: /^(9|70|8[47])/ },
  IE: { prefix: '353', trunk: '0', digits: [7, 10], premium: /^15/ },
  IT: { prefix: '39', trunk: '', digits: [6, 11], premium: /^(89|199|166|144)/ },
  LU: { prefix: '352', trunk: '', digits: [4, 11], premium: /^90/ },
  NL: { prefix: '31', trunk: '0', digits: [9, 9], premium: /^90/ },
  PT: { prefix: '351', trunk: '', digits: [9, 9], premium: /^(76|70)/ },
  // +1 is also a good part of the Caribbean, billed far more: those area codes are refused.
  US: {
    prefix: '1',
    trunk: '1',
    digits: [10, 10],
    premium: /^(900|976|242|246|264|268|284|340|345|441|473|649|658|664|670|671|684|721|758|767|784|787|809|829|849|868|869|876|939)/,
  },
};

export const countryName = (code: string): string =>
  code === 'US' ? t('United States and Canada') : (new Intl.DisplayNames([locale()], { type: 'region' }).of(code) ?? code);

const countryOf = (number: string): string | undefined => Object.keys(COUNTRIES).find((code) => number.startsWith(`+${COUNTRIES[code]!.prefix}`));

/**
 * The number, written “+33612345678”. A national number (“06 12 34 56 78”) is read as one of `home`, the country of
 * Ava's own number, if there is one. Throws a sentence the agent can act on.
 */
export function normalizeNumber(written: string, options: { countries: string[]; home?: string }): string {
  const compact = written.replace(/\(0\)/g, '').replace(/[\s.\-()/]/g, '').replace(/^00/, '+');
  if (!/^\+?\d+$/.test(compact)) throw new Error(t('This is not a phone number: {number}', { number: written }));
  const national = COUNTRIES[options.home ?? ''];
  const number = compact.startsWith('+')
    ? compact
    : national && compact.startsWith(national.trunk)
      ? `+${national.prefix}${compact.slice(national.trunk.length)}`
      : null;
  if (!number) throw new Error(t('Write the number with its country code, for example +33 6 12 34 56 78: {number}', { number: written }));
  const code = countryOf(number);
  if (!code || !options.countries.includes(code)) {
    throw new Error(t('Number refused: {number}. Allowed countries: {countries} (Tools → Phone).', { number: written, countries: options.countries.map(countryName).join(', ') || t('none') }));
  }
  const country = COUNTRIES[code]!;
  const rest = number.slice(country.prefix.length + 1);
  if (rest.length < country.digits[0] || rest.length > country.digits[1] || (code === 'FR' && rest.startsWith('0'))) {
    throw new Error(t('This number is not complete, or has too many digits: {number}', { number: written }));
  }
  if (country.premium.test(rest)) throw new Error(t('Premium-rate number refused: {number}', { number: written }));
  return number;
}

/**
 * Whether this number (“+33612345678”) is written in a text, in any usual way: “06 12 34 56 78”, “+33 (0)6.12…”. A number
 * that goes on after it is another number.
 */
export function isWritten(number: string, text: string, home?: string): boolean {
  const code = countryOf(number);
  if (!code) return false;
  const { prefix, trunk, digits } = COUNTRIES[code]!;
  const rest = number.slice(prefix.length + 1);
  const between = '[\\s.\\-()/]*';
  const spaced = (figures: string) => [...figures].join(between);
  // Where every number has the same length, what follows a space can be something else (“…78 30 minutes before”).
  const end = `(?!${digits[0] === digits[1] ? '' : between}\\d)`;
  const international = `(?:\\+|(?<!\\d)00)${between}${spaced(prefix)}${between}(?:\\(0\\))?${between}${spaced(rest)}${end}`;
  // Not the end of a number of another country.
  const national = `(?<!\\d)(?<!(?:\\+|00)\\d{1,3}${between})${spaced((trunk === '0' ? '0' : '') + rest)}${end}`;
  return new RegExp(code === home ? `${international}|${national}` : international).test(text);
}

/** The country of a number already written “+33…”, among those Ava knows. */
export const homeCountry = (number: string | null): string | undefined => (number ? countryOf(number) : undefined);

/** “+33 6 12 34 56 78”: a number you can check at a glance before you accept. */
export function readableNumber(number: string): string {
  const prefix = COUNTRIES[countryOf(number) ?? '']?.prefix;
  if (!prefix) return number;
  const rest = number.slice(prefix.length + 1);
  const start = rest.length % 2;
  return [`+${prefix}`, ...(start ? [rest[0]!] : []), ...(rest.slice(start).match(/\d\d/g) ?? [])].join(' ');
}

// ---- The text of an SMS
/** The characters of the short alphabet of SMS (GSM 03.38), then those that count double. */
const GSM = new Set('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà');
const GSM_DOUBLE = new Set('^{}\\[~]|€');

/** Typographic characters leave the short alphabet, and more than double the price of an SMS: they become plain ones. */
export const plainSms = (text: string): string =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d\u00ab\u00bb]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/" ([^"\n]*?) "/g, '"$1"')
    .trim();

/** How many SMS this text is billed as: 160 characters, or 70 as soon as one leaves the short alphabet (ê, ç, emoji…). */
export function smsCount(text: string): number {
  let short = 0;
  for (const c of text) {
    if (GSM.has(c)) short += 1;
    else if (GSM_DOUBLE.has(c)) short += 2;
    else return text.length <= 70 ? 1 : Math.ceil(text.length / 67);
  }
  return short <= 160 ? 1 : Math.ceil(short / 153);
}

/** The name an SMS comes from: 11 characters at most, plain letters, digits and spaces, at least one letter. */
export const SENDER_NAME = /^(?=.*[A-Za-z])[A-Za-z0-9 ]{1,11}$/;

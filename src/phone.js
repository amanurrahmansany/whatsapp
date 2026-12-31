const JID_SUFFIXES = ['@s.whatsapp.net', '@g.us', '@lid'];

/**
 * Normalize a phone number or WhatsApp JID into a valid WhatsApp JID and canonical phone digits.
 * Supports Bangladeshi local numbers (e.g. 01712345678, 1712345678, +8801712345678)
 * as well as international E.164 numbers and existing WhatsApp JIDs.
 *
 * @param {string} input
 * @param {string} [defaultCountryCode='880']
 * @returns {{ jid: string, phone: string, isGroup: boolean }}
 */
export function normalizePhoneToJid(input, defaultCountryCode = '880') {
  if (typeof input !== 'string') {
    throw new Error('Phone number must be a non-empty string.');
  }

  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Phone number cannot be empty.');
  }

  const lower = trimmed.toLowerCase();
  const matchedSuffix = JID_SUFFIXES.find((suffix) => lower.endsWith(suffix));
  if (matchedSuffix) {
    const rawUserPart = trimmed.slice(0, trimmed.length - matchedSuffix.length).trim();
    const userPart = matchedSuffix === '@g.us' ? rawUserPart : rawUserPart.split(':')[0];
    const validRe = matchedSuffix === '@g.us' ? /^[0-9-]+$/ : /^[0-9]+$/;
    if (!validRe.test(userPart)) {
      throw new Error(`Invalid WhatsApp JID: "${input}"`);
    }
    return {
      jid: `${userPart}${matchedSuffix}`,
      phone: userPart,
      isGroup: matchedSuffix === '@g.us',
    };
  }

  let digits = trimmed.replace(/\D/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  const cc = (defaultCountryCode || '880').replace(/\D/g, '');

  if (cc === '880') {
    if (/^01[3-9]\d{8}$/.test(digits)) {
      digits = `880${digits.slice(1)}`;
    } else if (/^1[3-9]\d{8}$/.test(digits)) {
      digits = `880${digits}`;
    }
  } else if (digits.startsWith('0') && digits.length >= 9 && digits.length <= 12) {
    digits = `${cc}${digits.slice(1)}`;
  }

  if (digits.length < 8 || digits.length > 15) {
    throw new Error(
      `Invalid phone number "${input}": expected 8 to 15 digits after normalization, got ${digits.length}.`
    );
  }

  return {
    jid: `${digits}@s.whatsapp.net`,
    phone: digits,
    isGroup: false,
  };
}

/**
 * Normalize a WhatsApp group ID or JID into a valid `@g.us` group JID.
 * Accepts either a full JID (`120363012345678901@g.us`) or raw group ID (`120363012345678901`).
 *
 * @param {string} input
 * @returns {{ jid: string, groupId: string }}
 */
export function normalizeGroupJid(input) {
  if (typeof input !== 'string') {
    throw new Error('Group ID must be a non-empty string.');
  }
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Group ID cannot be empty.');
  }

  const lower = trimmed.toLowerCase();
  if (lower.endsWith('@g.us')) {
    const groupId = trimmed.slice(0, -5).trim();
    if (!/^[0-9][0-9_-]{4,}$/.test(groupId)) {
      throw new Error(`Invalid WhatsApp group JID: "${input}"`);
    }
    return { jid: `${groupId}@g.us`, groupId };
  }

  if (trimmed.includes('@')) {
    throw new Error(`Expected a group JID (@g.us), got "${input}".`);
  }

  if (!/^[0-9][0-9_-]{4,}$/.test(trimmed)) {
    throw new Error(`Invalid WhatsApp group ID: "${input}"`);
  }

  return { jid: `${trimmed}@g.us`, groupId: trimmed };
}

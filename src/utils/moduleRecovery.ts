// Keep only an explicitly requested, short-lived draft in this tab.
// Never persist images, conversation state, provider settings or journals.
const key = 'accounting.module-recovery.v1';
const ttl = 5 * 60_000;

export function saveRecoveryDraft(text: string): boolean {
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ text, savedAt: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

export function takeRecoveryDraft(): string | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    window.sessionStorage.removeItem(key);
    const draft = JSON.parse(raw);
    const age = Date.now() - draft?.savedAt;
    return typeof draft?.text === 'string' && typeof draft.savedAt === 'number' &&
      age >= 0 && age < ttl ? draft.text : null;
  } catch {
    return null;
  }
}

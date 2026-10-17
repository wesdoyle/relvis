/** localStorage behind try/catch: reading the property, getItem and setItem can all throw (blocked storage, quota). */
export function safeStorage() {
  let ls: Storage | null = null;
  try { ls = window.localStorage; ls.getItem('flowerd:probe'); } catch { ls = null; }
  return {
    available: ls !== null,
    get(key: string): string | null { try { return ls?.getItem(key) ?? null; } catch { return null; } },
    set(key: string, value: string): boolean { try { if (!ls) return false; ls.setItem(key, value); return true; } catch { return false; } },
    remove(key: string): void { try { ls?.removeItem(key); } catch { /* ignore */ } },
    keys(): string[] { try { return ls ? Array.from({ length: ls.length }, (_, i) => ls!.key(i)).filter((k): k is string => !!k) : []; } catch { return []; } },
  };
}

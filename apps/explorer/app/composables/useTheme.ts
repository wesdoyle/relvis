import { ref, watch } from 'vue';
import { safeStorage } from '../utils/storage';

export type Theme = 'system' | 'light' | 'dark';

/** Colour theme: system follows the OS; light and dark set data-theme on <html> and are remembered. */
export function useTheme() {
  const storage = safeStorage();
  const saved = storage.get('flowerd:theme');
  const theme = ref<Theme>(saved === 'light' || saved === 'dark' ? saved : 'system');
  const apply = () => {
    if (typeof document === 'undefined') return;
    const el = document.documentElement;
    if (theme.value === 'system') el.removeAttribute('data-theme'); else el.setAttribute('data-theme', theme.value);
  };
  watch(theme, () => { apply(); if (theme.value === 'system') storage.remove('flowerd:theme'); else storage.set('flowerd:theme', theme.value); }, { immediate: true });
  return { theme, cycle() { theme.value = theme.value === 'system' ? 'dark' : theme.value === 'dark' ? 'light' : 'system'; } };
}

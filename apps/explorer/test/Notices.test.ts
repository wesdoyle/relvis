// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { ref, h, defineComponent } from 'vue';
import Notices, { type NoticeItem } from '../app/components/Notices.vue';
import { parseViewState } from '../app/utils/viewState';

describe('Notices', () => {
  it('shows the unknown-table notice from the URL parser and dismisses it', async () => {
    const parsed = parseViewState({ view: 'focus', t: 'public.nope' }, { tables: new Set(['public.a']), clusters: new Set() });
    expect(parsed.state.view).toBe('map'); // lands on the map
    const items = ref<NoticeItem[]>(parsed.notices.map((text) => ({ id: `url:${text}`, text })));
    const w = mount(defineComponent({ setup: () => () => h(Notices, { items: items.value, onDismiss: (id: string) => { items.value = items.value.filter((n) => n.id !== id); } }) }));
    expect(w.text()).toContain('public.nope');
    await w.find('button.x').trigger('click');
    expect(w.text()).not.toContain('public.nope'); expect(w.find('[data-notice]').exists()).toBe(false);
  });
  it('runs an action button', async () => {
    let ran = 0;
    const w = mount(Notices, { props: { items: [{ id: 'resume', text: 'Resume where you left off?', action: { label: 'Resume', run: () => { ran++; } } }] } });
    await w.find('button.act').trigger('click'); expect(ran).toBe(1);
  });
});

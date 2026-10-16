import { describe, it, expect } from 'vitest';
import { parseViewState, serializeViewState, shouldOfferResume, DEFAULT_VIEW } from '../app/utils/viewState';

const known = { tables: new Set(['app.users', 'app.teams']), clusters: new Set(['app']) };

describe('viewState', () => {
  it('defaults to the map', () => {
    expect(parseViewState({}, known).state).toEqual(DEFAULT_VIEW);
  });
  it('parses a focus URL', () => {
    const { state, notices } = parseViewState({ view: 'focus', t: 'app.users', d: '2', audit: '0', junction: '1', sel: 'app.users.email' }, known);
    expect(state).toMatchObject({ view: 'focus', t: 'app.users', d: 2, audit: false, junction: true, sel: 'app.users.email' });
    expect(notices).toEqual([]);
  });
  it('falls back to the map with a notice on an unknown table (Review Focus 4)', () => {
    const { state, notices } = parseViewState({ view: 'focus', t: 'app.nope' }, known);
    expect(state.view).toBe('map'); expect(state.t).toBeNull();
    expect(notices[0]).toMatch(/app\.nope/);
  });
  it('clamps depth and ignores junk', () => {
    expect(parseViewState({ view: 'focus', t: 'app.users', d: '9' }, known).state.d).toBe(3);
    expect(parseViewState({ view: 'banana' }, known).state.view).toBe('map');
  });
  it('parses and validates path', () => {
    expect(parseViewState({ path: 'app.users,app.teams', pi: '1' }, known).state).toMatchObject({ path: ['app.users', 'app.teams'], pi: 1 });
    expect(parseViewState({ path: 'app.users,app.zzz' }, known).state.path).toBeNull();
  });
  it('serializes only non-default fields and round-trips', () => {
    const s = { ...DEFAULT_VIEW, view: 'focus' as const, t: 'app.users', d: 2 as const, audit: false };
    const q = serializeViewState(s);
    expect(q).toEqual({ view: 'focus', t: 'app.users', d: '2', audit: '0' });
    expect(parseViewState(q, known).state).toEqual(s);
  });
  it('views default off; only views=1 turns them on', () => {
    expect(DEFAULT_VIEW.views).toBe(false);
    expect(parseViewState({}, known).state.views).toBe(false);
    expect(parseViewState({ views: '1' }, known).state.views).toBe(true);
    expect(parseViewState({ views: '0' }, known).state.views).toBe(false);
    expect(parseViewState({ views: 'yes' }, known).state.views).toBe(false);
    expect(serializeViewState({ ...DEFAULT_VIEW, views: true })).toEqual({ views: '1' });
    expect(serializeViewState(DEFAULT_VIEW)).toEqual({});
  });
  it('treats an empty array element as absent', () => {
    expect(parseViewState({ t: ['', 'app.users'] }, known).state.t).toBeNull();
  });
  it('offers resume only when the page is opened without view state', () => {
    expect(shouldOfferResume({}, '/?view=focus&t=app.users', '/')).toBe(true);
    expect(shouldOfferResume({}, '/', '/')).toBe(false);
    expect(shouldOfferResume({}, null, '/')).toBe(false);
    for (const q of [{ view: 'focus', t: 'app.users' }, { sel: 'app.users' }, { c: 'app' }, { audit: '0' }]) expect(shouldOfferResume(q, '/?view=focus&t=app.teams', '/?x')).toBe(false);
    expect(shouldOfferResume({ utm_source: 'x' }, '/?sel=app.users', '/?utm_source=x')).toBe(true);
  });
  it('lens defaults to structure and round-trips cleanup', () => {
    expect(parseViewState({}, known).state.lens).toBe('structure');
    const q = serializeViewState({ ...DEFAULT_VIEW, lens: 'cleanup' });
    expect(q).toEqual({ lens: 'cleanup' });
    expect(parseViewState(q, known).state.lens).toBe('cleanup');
    expect(parseViewState({ lens: 'bogus' }, known).state.lens).toBe('structure');
  });
});

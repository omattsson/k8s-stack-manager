// In px as a string: in `sx`, a width of 1 means 100%.
export const visuallyHidden = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  margin: '-1px',
  padding: 0,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
  border: 0,
} as const;

/** Chromium does not scroll a part-visible control on focus; this shows all of it (#834). */
export const revealOnFocus = (e: { currentTarget: HTMLElement }) =>
  e.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });

/** Focus ring of a scroll box that is a Tab stop. Inside, because the page clips an outer ring. */
export const scrollBoxFocusSx = {
  '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
} as const;

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Box, Button, Menu, MenuItem, Typography, useMediaQuery, useTheme } from '@mui/material';

// Heights of the bars on the page; the scroll padding is the tallest one.
const barHeights = new Map<HTMLElement, number>();
const applyScrollPadding = () => {
  const tallest = Math.max(0, ...barHeights.values());
  document.documentElement.style.scrollPaddingBottom = barHeights.size ? `${tallest}px` : '';
};

interface BarAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

interface BottomBarProps {
  /** The name of the region, for example "Unsaved changes". */
  label: string;
  summary: string;
  warning?: string;
  /** Shown last, and kept on a phone. */
  mainAction?: BarAction;
  /** Below 900 px these move into a More menu. */
  actions?: BarAction[];
}

/**
 * The inverted bar (dark on a light page, light on a dark page) for save, create and bulk actions. Mount it only while there is
 * something to act on. It sticks to the bottom of the content column and comes
 * after the page content in the Tab order.
 */
const BottomBar = ({ label, summary, warning, mainAction, actions = [] }: BottomBarProps) => {
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('md'));
  const ref = useRef<HTMLDivElement>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const moreId = useId();
  // The More button is gone on a wide screen: forget its anchor, so the menu does not reopen later.
  if (!phone && menuAnchor) setMenuAnchor(null);

  // A focused control scrolled into view stays above the bar (WCAG 2.4.11).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const height = el.offsetHeight;
      barHeights.set(el, height);
      applyScrollPadding();
      // The padding only acts on later scrolls: bring an already focused control out from under the bar.
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body && !el.contains(active)
        && active.getBoundingClientRect().bottom > window.innerHeight - height) {
        active.scrollIntoView({ block: 'nearest' });
      }
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      barHeights.delete(el);
      applyScrollPadding();
    };
  }, []);

  // The theme's primary focus ring is under 3:1 on the bar.
  const focusSx = { '&:focus-visible, &.Mui-focusVisible': { outlineColor: theme.palette.tokens.onBar } };
  const outlinedSx = { color: 'inherit', borderColor: theme.palette.tokens.barLine, ...focusSx };
  const mainSx = {
    ...focusSx,
    bgcolor: theme.palette.tokens.onBar,
    color: theme.palette.tokens.bar,
    '&:hover': { bgcolor: theme.palette.tokens.onDark2 },
  };

  return (
    <Box
      ref={ref}
      role="region"
      aria-label={label}
      sx={{
        position: 'sticky', bottom: 0, zIndex: theme.zIndex.appBar - 1, mt: 3,
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, px: 2, py: 1.5, borderRadius: 1,
        bgcolor: theme.palette.tokens.bar, color: theme.palette.tokens.onBar,
      }}
    >
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>{summary}</Typography>
        <Box aria-live="polite">
          {warning && <Typography variant="body2" sx={{ color: theme.palette.tokens.warnOnDark }}>{warning}</Typography>}
        </Box>
      </Box>
      {phone && actions.length > 0 && (
        <>
          <Button
            id={moreId}
            variant="outlined"
            sx={outlinedSx}
            aria-haspopup="menu"
            aria-expanded={!!menuAnchor}
            aria-controls={menuAnchor ? menuId : undefined}
            onClick={(e) => setMenuAnchor(e.currentTarget)}
          >
            More
          </Button>
          <Menu
            id={menuId}
            anchorEl={menuAnchor}
            open={!!menuAnchor}
            onClose={() => setMenuAnchor(null)}
            slotProps={{ list: { 'aria-labelledby': moreId } }}
          >
            {actions.map((a) => (
              <MenuItem key={a.label} disabled={a.disabled} onClick={() => { setMenuAnchor(null); a.onClick(); }}>{a.label}</MenuItem>
            ))}
          </Menu>
        </>
      )}
      {!phone && actions.map((a) => (
        <Button key={a.label} variant="outlined" sx={outlinedSx} disabled={a.disabled} onClick={a.onClick}>{a.label}</Button>
      ))}
      {mainAction && (
        <Button variant="contained" disableElevation sx={mainSx} disabled={mainAction.disabled} onClick={mainAction.onClick}>{mainAction.label}</Button>
      )}
    </Box>
  );
};

export default BottomBar;

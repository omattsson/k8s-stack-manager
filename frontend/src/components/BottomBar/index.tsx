import { useLayoutEffect, useRef, useState } from 'react';
import { Box, Button, Menu, MenuItem, Typography, useMediaQuery, useTheme } from '@mui/material';

interface BarAction {
  label: string;
  onClick: () => void;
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
 * The dark bar for save, create and bulk actions. Mount it only while there is
 * something to act on. It sticks to the bottom of the content column and comes
 * after the page content in the Tab order.
 */
const BottomBar = ({ label, summary, warning, mainAction, actions = [] }: BottomBarProps) => {
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('md'));
  const ref = useRef<HTMLDivElement>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);

  // A focused control scrolled into view stays above the bar (WCAG 2.4.11).
  // shortcut: measured on each render, not on a viewport resize; add a ResizeObserver if the bar wraps.
  useLayoutEffect(() => {
    document.documentElement.style.scrollPaddingBottom = `${ref.current?.offsetHeight ?? 0}px`;
  });
  useLayoutEffect(() => () => { document.documentElement.style.scrollPaddingBottom = ''; }, []);

  const outlinedSx = { color: 'inherit', borderColor: theme.palette.tokens.barLine };
  const mainSx = {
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
        {warning && <Typography variant="body2" sx={{ color: theme.palette.tokens.warnOnDark }}>{warning}</Typography>}
      </Box>
      {phone && actions.length > 0 && (
        <>
          <Button variant="outlined" sx={outlinedSx} aria-haspopup="menu" onClick={(e) => setMenuAnchor(e.currentTarget)}>
            More
          </Button>
          <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)}>
            {actions.map((a) => (
              <MenuItem key={a.label} onClick={() => { setMenuAnchor(null); a.onClick(); }}>{a.label}</MenuItem>
            ))}
          </Menu>
        </>
      )}
      {!phone && actions.map((a) => (
        <Button key={a.label} variant="outlined" sx={outlinedSx} onClick={a.onClick}>{a.label}</Button>
      ))}
      {mainAction && (
        <Button variant="contained" disableElevation sx={mainSx} onClick={mainAction.onClick}>{mainAction.label}</Button>
      )}
    </Box>
  );
};

export default BottomBar;

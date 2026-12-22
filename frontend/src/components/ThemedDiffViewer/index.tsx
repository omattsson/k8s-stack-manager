import { useEffect, useRef } from 'react';
import { Box, useTheme } from '@mui/material';
import ReactDiffViewer, { type ReactDiffViewerProps } from 'react-diff-viewer-continued';


/** The diff viewer in the colour mode of the app, with readable line numbers. */
const ThemedDiffViewer = (props: Omit<ReactDiffViewerProps, 'styles' | 'useDarkTheme'>) => {
  const { palette, breakpoints } = useTheme();
  const boxRef = useRef<HTMLDivElement>(null);
  // The library makes each fold row a button that holds its own button (axe nested-interactive,
  // two Tab stops): keep only the inner button. Rows are redrawn on expand, so watch for them.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const strip = () => box.querySelectorAll('tr[role="button"]').forEach((tr) => {
      tr.removeAttribute('role');
      tr.removeAttribute('tabindex');
    });
    strip();
    const observer = new MutationObserver(strip);
    observer.observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ['role'] });
    return () => observer.disconnect();
  }, []);
  const styles: ReactDiffViewerProps['styles'] = {
    // The library draws line numbers at half opacity: 2.9:1 to 3.2:1 on their gutters.
    gutter: { pre: { opacity: 1 } },
    // The library fixes the title height below one line plus padding, and resets the pre margin
    // only inside the diff table: both clip the column titles (#755).
    titleBlock: { height: 'auto', pre: { margin: 0 } },
    // The expand-all and fold-all button: 44 px below md (#823).
    allExpandButton: { [breakpoints.down('md')]: { minWidth: 44, minHeight: 44 } },
    // The fold row and its button sit in clipping boxes: draw the ring inside (#824).
    codeFold: {
      '& button:focus-visible': { outlineOffset: -2 },
      [breakpoints.down('md')]: { height: 44, '& button': { minHeight: 44, minWidth: 44 } },
    },
  };
  return (
    <Box ref={boxRef}>
      <ReactDiffViewer {...props} useDarkTheme={palette.mode === 'dark'} styles={styles} />
    </Box>
  );
};

export default ThemedDiffViewer;

import { useTheme } from '@mui/material';
import ReactDiffViewer, { type ReactDiffViewerProps } from 'react-diff-viewer-continued';


/** The diff viewer in the colour mode of the app, with readable line numbers. */
const ThemedDiffViewer = (props: Omit<ReactDiffViewerProps, 'styles' | 'useDarkTheme'>) => {
  const { palette, breakpoints } = useTheme();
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
      '&:focus-visible, & button:focus-visible': { outlineOffset: -2 },
      [breakpoints.down('md')]: { height: 44, '& button': { minHeight: 44, minWidth: 44 } },
    },
  };
  return <ReactDiffViewer {...props} useDarkTheme={palette.mode === 'dark'} styles={styles} />;
};

export default ThemedDiffViewer;

import { useTheme } from '@mui/material';
import ReactDiffViewer, { type ReactDiffViewerProps } from 'react-diff-viewer-continued';


/** The diff viewer in the colour mode of the app, with readable line numbers. */
const ThemedDiffViewer = (props: Omit<ReactDiffViewerProps, 'styles' | 'useDarkTheme'>) => {
  const { palette, breakpoints } = useTheme();
  const styles: ReactDiffViewerProps['styles'] = {
    // The library draws line numbers at half opacity: 2.9:1 to 3.2:1 on their gutters.
    gutter: { pre: { opacity: 1 } },
    // The expand-all and fold-all button: 44 px below md (#823).
    allExpandButton: { [breakpoints.down('md')]: { minWidth: 44, minHeight: 44 } },
  };
  return <ReactDiffViewer {...props} useDarkTheme={palette.mode === 'dark'} styles={styles} />;
};

export default ThemedDiffViewer;

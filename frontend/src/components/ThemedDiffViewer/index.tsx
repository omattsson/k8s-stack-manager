import { useTheme } from '@mui/material';
import ReactDiffViewer, { type ReactDiffViewerProps } from 'react-diff-viewer-continued';

// The library draws line numbers at half opacity: 2.9:1 to 3.2:1 on their gutters.
const styles: ReactDiffViewerProps['styles'] = {
  gutter: { pre: { opacity: 1 } },
  // The expand-all and fold-all button: 44 px below md (#823). 899.95px is MUI's down('md').
  allExpandButton: { '@media (max-width: 899.95px)': { minWidth: 44, minHeight: 44 } },
};

/** The diff viewer in the colour mode of the app, with readable line numbers. */
const ThemedDiffViewer = (props: Omit<ReactDiffViewerProps, 'styles' | 'useDarkTheme'>) => {
  const { palette } = useTheme();
  return <ReactDiffViewer {...props} useDarkTheme={palette.mode === 'dark'} styles={styles} />;
};

export default ThemedDiffViewer;

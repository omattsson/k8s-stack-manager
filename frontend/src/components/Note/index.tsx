import type { ReactNode } from 'react';
import { Box } from '@mui/material';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import type { DesignTokens } from '../../theme/palette';
import { visuallyHidden } from '../../utils/visuallyHidden';

type Tone = 'neutral' | 'warning' | 'error';

const TONES: Record<Tone, { ink: keyof DesignTokens; bg: keyof DesignTokens; line: keyof DesignTokens; Icon: typeof InfoOutlinedIcon; prefix?: string }> = {
  neutral: { ink: 'ink2', bg: 'paper', line: 'line', Icon: InfoOutlinedIcon },
  warning: { ink: 'warnInk', bg: 'warnWash', line: 'warnLine', Icon: WarningAmberIcon, prefix: 'Warning:' },
  error: { ink: 'errInk', bg: 'errWash', line: 'errLine', Icon: ErrorOutlineIcon, prefix: 'Error:' },
};

interface NoteProps {
  tone: Tone;
  children: ReactNode;
}

/** A quiet line of context that stays on the page. */
const Note = ({ tone, children }: NoteProps) => {
  const { ink, bg, line, Icon, prefix } = TONES[tone];
  return (
    <Box
      data-testid="note"
      sx={{
        display: 'flex', alignItems: 'flex-start', gap: 1, px: 1.5, py: 1, borderRadius: 1,
        border: '1px solid', borderColor: (t) => t.palette.tokens[line],
        color: (t) => t.palette.tokens[ink], bgcolor: (t) => t.palette.tokens[bg],
      }}
    >
      <Icon fontSize="small" aria-hidden sx={{ mt: '2px' }} />
      <Box sx={{ typography: 'body2' }}>
        {prefix && <Box component="span" sx={visuallyHidden}>{prefix} </Box>}
        {children}
      </Box>
    </Box>
  );
};

export default Note;

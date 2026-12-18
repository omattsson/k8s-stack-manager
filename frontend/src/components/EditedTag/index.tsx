import { Box } from '@mui/material';

/** Marks a field with an unsaved change, next to the save bar summary (#755). */
// The space keeps "<label> Edited" as the accessible name; a flex row drops it.
const EditedTag = () => (<>{' '}
  <Box
    component="span"
    sx={{
      display: 'inline-block', ml: 0.5, px: 0.75, border: 1, borderRadius: 1,
      borderColor: 'tokens.warnLine', color: 'tokens.warnInk',
      fontSize: 11, fontWeight: 600, lineHeight: 1.6, verticalAlign: 'middle', textTransform: 'none',
    }}
  >
    Edited
  </Box>
</>);
// The tag beside a field, level with the input.
export const FieldEditedTag = () => <Box component="span" sx={{ mt: 1.25 }}><EditedTag /></Box>;
export const editedRowSx = { display: 'flex', alignItems: 'flex-start', gap: 2, flexWrap: 'wrap' } as const;
// A changed outlined field: a 2 px warn border on a warn wash.
export const editedFieldSx = {
  '& .MuiOutlinedInput-root': { bgcolor: 'tokens.warnWash' },
  // Focus and error keep their own outline.
  '& .MuiOutlinedInput-notchedOutline, & .MuiOutlinedInput-root:hover:not(.Mui-focused):not(.Mui-error) .MuiOutlinedInput-notchedOutline': { borderColor: 'tokens.warnLine', borderWidth: 2 },
} as const;

export default EditedTag;

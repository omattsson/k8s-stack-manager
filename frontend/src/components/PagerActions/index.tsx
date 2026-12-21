import { Box, Button, type TablePaginationActionsProps } from '@mui/material';

/** Previous and Next in words, in place of the arrow icons of TablePagination. */
const PagerActions = ({ count, page, rowsPerPage, onPageChange }: TablePaginationActionsProps) => (
  <Box sx={{ display: 'flex', gap: 1, ml: 2 }}>
    <Button size="small" disabled={page === 0} onClick={(e) => onPageChange(e, page - 1)}>Previous</Button>
    <Button size="small" disabled={(page + 1) * rowsPerPage >= count} onClick={(e) => onPageChange(e, page + 1)}>Next</Button>
  </Box>
);

export default PagerActions;

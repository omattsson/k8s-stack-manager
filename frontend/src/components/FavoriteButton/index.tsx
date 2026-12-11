import { useEffect, useState, type MouseEvent } from 'react';
import { IconButton, Tooltip } from '@mui/material';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import { favoriteService } from '../../api/client';

interface FavoriteButtonProps {
  entityType: 'definition' | 'instance' | 'template';
  entityId: string;
  size?: 'small' | 'medium';
  initialFavorited?: boolean;
  /** Called after the server accepts a toggle, with the new state. */
  onChange?: (favorited: boolean) => void;
}

const FavoriteButton = ({ entityType, entityId, size = 'small', initialFavorited, onChange }: FavoriteButtonProps) => {
  const [isFavorite, setIsFavorite] = useState(initialFavorited ?? false);
  const [loading, setLoading] = useState(initialFavorited === undefined);

  useEffect(() => {
    if (initialFavorited !== undefined) {
      setIsFavorite(initialFavorited);
      setLoading(false);
      return;
    }
    // Reset state when entity changes to avoid showing stale values
    setLoading(true);
    setIsFavorite(false);
    let cancelled = false;
    const check = async () => {
      try {
        const result = await favoriteService.check(entityType, entityId);
        if (!cancelled) setIsFavorite(result);
      } catch {
        // Ignore — default to not-favorited
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    check();
    return () => { cancelled = true; };
  }, [entityType, entityId, initialFavorited]);

  const handleToggle = async (e: MouseEvent) => {
    e.stopPropagation();
    setLoading(true);
    const next = !isFavorite;
    try {
      if (next) {
        await favoriteService.add(entityType, entityId);
      } else {
        await favoriteService.remove(entityType, entityId);
      }
      setIsFavorite(next);
    } catch {
      return; // Keep the current state.
    } finally {
      setLoading(false);
    }
    onChange?.(next);
  };

  return (
    <Tooltip title={isFavorite ? 'Remove from favorites' : 'Add to favorites'}>
      <span>
        <IconButton
          size={size}
          onClick={handleToggle}
          disabled={loading}
          aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
          sx={{ color: isFavorite ? 'warning.main' : 'action.disabled' }}
        >
          {isFavorite ? <StarIcon fontSize={size} /> : <StarBorderIcon fontSize={size} />}
        </IconButton>
      </span>
    </Tooltip>
  );
};

export default FavoriteButton;

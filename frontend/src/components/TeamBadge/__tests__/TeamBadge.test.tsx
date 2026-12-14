import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import TeamBadge from '../index';

describe('TeamBadge', () => {
  it('shows the team name', () => {
    render(<TeamBadge teamName="platform" />);
    expect(screen.getByText('platform')).toBeInTheDocument();
  });

  it('reads as "Team: <name>"', () => {
    const { container } = render(<TeamBadge teamName="platform" />);
    expect(container).toHaveTextContent('Team: platform');
  });

  it.each([undefined, ''])('renders nothing without a team (%j)', (teamName) => {
    const { container } = render(<TeamBadge teamName={teamName} />);
    expect(container).toBeEmptyDOMElement();
  });
});

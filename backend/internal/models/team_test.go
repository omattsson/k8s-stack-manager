package models

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func strPtr(s string) *string { return &s }

func TestTeamValidate(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		team    Team
		wantErr bool
	}{
		{name: "valid", team: Team{Name: "team-a", Description: "d", OIDCGroup: strPtr("group-a")}},
		{name: "valid without group", team: Team{Name: "team-a"}},
		{name: "name of 100 characters", team: Team{Name: strings.Repeat("a", 100)}},
		{name: "empty name", team: Team{}, wantErr: true},
		{name: "name of spaces only", team: Team{Name: "   "}, wantErr: true},
		{name: "name of 101 characters", team: Team{Name: strings.Repeat("a", 101)}, wantErr: true},
		{name: "description of 501 characters", team: Team{Name: "team-a", Description: strings.Repeat("a", 501)}, wantErr: true},
		{name: "oidc_group of 256 characters", team: Team{Name: "team-a", OIDCGroup: strPtr(strings.Repeat("g", 256))}, wantErr: true},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			team := tt.team
			err := team.Validate()
			if tt.wantErr {
				assert.Error(t, err)
			} else {
				assert.NoError(t, err)
			}
		})
	}
}

func TestTeamValidate_Normalizes(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name      string
		team      Team
		wantName  string
		wantGroup *string
	}{
		{name: "name is trimmed", team: Team{Name: "  team-a  "}, wantName: "team-a"},
		{name: "blank group becomes NULL", team: Team{Name: "t", OIDCGroup: strPtr("   ")}, wantName: "t"},
		{name: "empty group becomes NULL", team: Team{Name: "t", OIDCGroup: strPtr("")}, wantName: "t"},
		{name: "group is trimmed", team: Team{Name: "t", OIDCGroup: strPtr(" group-a ")}, wantName: "t", wantGroup: strPtr("group-a")},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			team := tt.team
			require.NoError(t, team.Validate())
			assert.Equal(t, tt.wantName, team.Name)
			assert.Equal(t, tt.wantGroup, team.OIDCGroup)
		})
	}
}

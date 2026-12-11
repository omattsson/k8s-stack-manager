package test

import (
	"reflect"
	"slices"
	"time"

	"backend/internal/models"
	"backend/pkg/dberrors"

	"gorm.io/gorm/schema"
)

// UpdateInstanceColumns does to the rows of a mock what
// StackInstanceRepository.UpdateColumns does to the table.
func UpdateInstanceColumns(rows map[string]*models.StackInstance, inst *models.StackInstance, columns []string) error {
	if err := models.CheckInstanceColumns(columns); err != nil {
		return dberrors.NewDatabaseError("update_columns", err)
	}
	stored, ok := rows[inst.ID]
	if !ok {
		return dberrors.NewDatabaseError("update_columns", dberrors.ErrNotFound)
	}
	inst.UpdatedAt = time.Now().UTC()
	d, s := reflect.ValueOf(stored).Elem(), reflect.ValueOf(inst).Elem()
	naming := schema.NamingStrategy{}
	for i := range s.NumField() {
		name := naming.ColumnName("", s.Type().Field(i).Name)
		if name == "updated_at" || slices.Contains(columns, name) {
			d.Field(i).Set(s.Field(i))
		}
	}
	return nil
}

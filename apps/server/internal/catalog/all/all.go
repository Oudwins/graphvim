// Package all registers every built-in block type with the catalog.
// Import it for side effects:
//
//	import _ "github.com/Oudwins/graphvim/apps/server/internal/catalog/all"
package all

import (
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/description"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/diff"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/entities"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/excerpt"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/findings"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/graph"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/highlights"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/html"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/interfaces"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/prose"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/pseudocode"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/section"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/suggestions"
	_ "github.com/Oudwins/graphvim/apps/server/internal/catalog/table"
)

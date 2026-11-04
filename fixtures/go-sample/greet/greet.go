// Package greet builds greetings.
package greet

import "strings"

// Greeter greets people with a prefix.
type Greeter struct {
	Prefix string
	count  int
}

// New returns a Greeter using prefix.
func New(prefix string) *Greeter {
	return &Greeter{Prefix: prefix}
}

// Greet returns a greeting for name and counts it.
func (g *Greeter) Greet(name string) string {
	g.count++
	return g.Prefix + ", " + strings.ToUpper(name) + "!"
}

// Count reports how many greetings were made.
func (g *Greeter) Count() int { return g.count }

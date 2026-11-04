// Package shapes has an interface with two implementations.
package shapes

import "math"

// Shape is anything with an area.
type Shape interface {
	Area() float64
	Name() string
}

// Rect is an axis-aligned rectangle.
type Rect struct {
	W, H float64
}

// Area returns the rectangle's area.
func (r Rect) Area() float64 { return r.W * r.H }

// Name returns "rect".
func (r Rect) Name() string { return "rect" }

// Circle is a circle with a radius.
type Circle struct {
	R float64
}

// Area returns the circle's area.
func (c Circle) Area() float64 { return math.Pi * c.R * c.R }

// Name returns "circle".
func (c Circle) Name() string { return "circle" }

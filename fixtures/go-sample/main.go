package main

import (
	"fmt"
	"strings"

	"example.com/gosample/greet"
	"example.com/gosample/shapes"
)

func main() {
	g := greet.New("Hello")
	fmt.Println(g.Greet("gopher"))

	all := []shapes.Shape{shapes.Rect{W: 2, H: 3}, shapes.Circle{R: 1}}
	for _, s := range all {
		fmt.Println(shapes.Describe(s))
	}
	biggest := shapes.Largest(all)
	fmt.Println(strings.Repeat("-", 10), biggest.Name(), g.Count())
}

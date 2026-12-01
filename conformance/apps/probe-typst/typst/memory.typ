// Holds more and more, doubling an array until stopped.
#let a = (0,)
#for i in range(48) { a = a + a }
#a.len()

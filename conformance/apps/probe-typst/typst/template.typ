// A template the documents import: the app's own Typst file.
#let letter(body) = {
  set page(paper: "a5", margin: 2cm)
  set text(font: "Libertinus Serif", size: 11pt)
  image("/images/mark.svg", width: 2cm)
  body
}

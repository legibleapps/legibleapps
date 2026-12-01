// Fails on purpose, so the message shows what the render was given.
#panic(datetime.today().display() + " " + sys.inputs.at("name", default: "(no name)"))

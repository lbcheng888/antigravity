SWIFTC ?= swiftc
TARGET ?= agy-desktop-script

.PHONY: all clean check-bootstrap

all: $(TARGET)

$(TARGET): main.swift bootstrap.js
	$(SWIFTC) -O main.swift -framework JavaScriptCore -framework Foundation -o $@

check-bootstrap: bootstrap.js
	node --check bootstrap.js

clean:
	rm -f $(TARGET)

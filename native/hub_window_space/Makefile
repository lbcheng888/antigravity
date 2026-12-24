CC ?= clang
NODE_BIN ?= $(shell which node)
NODE_INCLUDE ?= $(shell dirname $$(dirname $(NODE_BIN)))/include/node
TARGET ?= hub_window_space.node

CFLAGS = -O2 -Wall -Wextra -fPIC -I"$(NODE_INCLUDE)"
LDFLAGS = -bundle -undefined dynamic_lookup -framework CoreFoundation -framework CoreGraphics

.PHONY: all clean check-exports

all: $(TARGET)

$(TARGET): hub_window_space.c
	$(CC) $(CFLAGS) $(LDFLAGS) -o $@ $<

check-exports: $(TARGET)
	nm -gU $(TARGET)

clean:
	rm -f $(TARGET)

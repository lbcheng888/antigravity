SWIFTC ?= swiftc
SOURCES := $(wildcard Sources/*.swift)
OUT ?= /tmp/agy_desktop_helper_rebuilt
TARGET ?= arm64-apple-macosx13.0

FRAMEWORKS := \
	-framework AppKit \
	-framework ApplicationServices \
	-framework Carbon \
	-framework CoreGraphics \
	-framework CoreMedia \
	-framework CoreServices \
	-framework CoreVideo \
	-framework Foundation \
	-framework IOKit \
	-framework Metal \
	-framework QuartzCore \
	-framework ScreenCaptureKit \
	-framework Security \
	-framework VideoToolbox

.PHONY: all build verify clean

all: build

build:
	$(SWIFTC) -O -target $(TARGET) $(SOURCES) $(FRAMEWORKS) -o $(OUT)

verify: build
	@echo "=== fatalError check ==="
	@grep -c "fatalError" Sources/*.swift || true
	@echo "=== probe --no-tcc ==="
	@$(OUT) probe --no-tcc

clean:
	rm -f $(OUT)

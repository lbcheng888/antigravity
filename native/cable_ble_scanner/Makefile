SWIFTC ?= swiftc
TARGET ?= cable_ble_scanner

.PHONY: all clean

all: $(TARGET)

$(TARGET): main.swift
	$(SWIFTC) -O main.swift -framework CoreBluetooth -framework Foundation -o $@

clean:
	rm -f $(TARGET)

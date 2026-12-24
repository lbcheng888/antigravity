package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/bits"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

const protoMaxDepth = 48
const protoMaxField = 536870911

var protoEnums = map[string]map[int64]string{
	"Label":        {1: "LABEL_OPTIONAL", 2: "LABEL_REQUIRED", 3: "LABEL_REPEATED"},
	"Type":         {1: "TYPE_DOUBLE", 2: "TYPE_FLOAT", 3: "TYPE_INT64", 4: "TYPE_UINT64", 5: "TYPE_INT32", 6: "TYPE_FIXED64", 7: "TYPE_FIXED32", 8: "TYPE_BOOL", 9: "TYPE_STRING", 10: "TYPE_GROUP", 11: "TYPE_MESSAGE", 12: "TYPE_BYTES", 13: "TYPE_UINT32", 14: "TYPE_ENUM", 15: "TYPE_SFIXED32", 16: "TYPE_SFIXED64", 17: "TYPE_SINT32", 18: "TYPE_SINT64"},
	"OptimizeMode": {1: "SPEED", 2: "CODE_SIZE", 3: "LITE_RUNTIME"},
	"CType":        {0: "STRING", 1: "CORD", 2: "STRING_PIECE"},
	"JSType":       {0: "JS_NORMAL", 1: "JS_STRING", 2: "JS_NUMBER"},
	"Retention":    {0: "RETENTION_UNKNOWN", 1: "RETENTION_RUNTIME", 2: "RETENTION_SOURCE"},
	"Target":       {0: "TARGET_TYPE_UNKNOWN", 1: "TARGET_TYPE_FILE", 2: "TARGET_TYPE_EXTENSION_RANGE", 3: "TARGET_TYPE_MESSAGE", 4: "TARGET_TYPE_FIELD", 5: "TARGET_TYPE_ONEOF", 6: "TARGET_TYPE_ENUM", 7: "TARGET_TYPE_ENUM_ENTRY", 8: "TARGET_TYPE_SERVICE", 9: "TARGET_TYPE_METHOD"},
	"Idempotency":  {0: "IDEMPOTENCY_UNKNOWN", 1: "NO_SIDE_EFFECTS", 2: "IDEMPOTENT"},
	"Edition":      {0: "EDITION_UNKNOWN", 1: "EDITION_1_TEST_ONLY", 2: "EDITION_2_TEST_ONLY", 900: "EDITION_LEGACY", 998: "EDITION_PROTO2", 999: "EDITION_PROTO3", 1000: "EDITION_2023", 1001: "EDITION_2024", 9999: "EDITION_UNSTABLE", 99997: "EDITION_99997_TEST_ONLY", 99998: "EDITION_99998_TEST_ONLY", 99999: "EDITION_99999_TEST_ONLY", 2147483647: "EDITION_MAX"},
	"FieldPresence": {0: "FIELD_PRESENCE_UNKNOWN", 1: "EXPLICIT", 2: "IMPLICIT", 3: "LEGACY_REQUIRED"},
	"EnumType":     {0: "ENUM_TYPE_UNKNOWN", 1: "OPEN", 2: "CLOSED"},
	"RepEnc":       {0: "REPEATED_FIELD_ENCODING_UNKNOWN", 1: "PACKED", 2: "EXPANDED"},
	"Utf8":         {0: "UTF8_VALIDATION_UNKNOWN", 2: "VERIFY", 3: "NONE"},
	"MsgEnc":       {0: "MESSAGE_ENCODING_UNKNOWN", 1: "LENGTH_PREFIXED", 2: "DELIMITED"},
	"JsonFmt":      {0: "JSON_FORMAT_UNKNOWN", 1: "ALLOW", 2: "LEGACY_BEST_EFFORT"},
	"Naming":       {0: "ENFORCE_NAMING_STYLE_UNKNOWN", 1: "STYLE2024", 2: "STYLE_LEGACY"},
	"DefVis":       {0: "DEFAULT_SYMBOL_VISIBILITY_UNKNOWN", 1: "EXPORT_ALL", 2: "EXPORT_TOP_LEVEL", 3: "LOCAL_ALL", 4: "STRICT"},
	"Visibility":   {0: "VISIBILITY_UNSET", 1: "LOCAL", 2: "EXPORT"},
	"Verification": {0: "DECLARATION", 1: "UNVERIFIED"},
}

var protoStrictEnums = map[string]bool{"Label": true, "Type": true}
var protoLenientExtra = map[string]bool{"FeatureSupport": true, "EditionDefault": true, "ExtDeclaration": true}
var protoExtOK = map[string]bool{
	"FileOptions": true, "MessageOptions": true, "FieldOptions": true, "OneofOptions": true,
	"ExtensionRangeOptions": true, "EnumOptions": true, "EnumValueOptions": true,
	"ServiceOptions": true, "MethodOptions": true, "FeatureSet": true,
}

type pFieldSpec struct {
	num  uint64
	name string
	typ  string
	rep  bool
	ref  string
}

var protoSchema map[string]map[uint64]pFieldSpec

func init() {
	protoSchema = make(map[string]map[uint64]pFieldSpec)
	add := func(mt string, fields ...pFieldSpec) {
		m := make(map[uint64]pFieldSpec, len(fields))
		for _, f := range fields {
			m[f.num] = f
		}
		protoSchema[mt] = m
	}
	f := func(num uint64, name, typ string) pFieldSpec { return pFieldSpec{num: num, name: name, typ: typ} }
	fr := func(num uint64, name, typ string) pFieldSpec { return pFieldSpec{num: num, name: name, typ: typ, rep: true} }
	fe := func(num uint64, name, ref string) pFieldSpec { return pFieldSpec{num: num, name: name, typ: "enum", ref: ref} }
	fer := func(num uint64, name, ref string) pFieldSpec { return pFieldSpec{num: num, name: name, typ: "enum", rep: true, ref: ref} }
	fm := func(num uint64, name, ref string) pFieldSpec { return pFieldSpec{num: num, name: name, typ: "msg", ref: ref} }
	fmr := func(num uint64, name, ref string) pFieldSpec { return pFieldSpec{num: num, name: name, typ: "msg", rep: true, ref: ref} }

	add("FileDescriptorProto",
		f(1, "name", "path"), f(2, "package", "pkg"), fr(3, "dependency", "path"),
		fmr(4, "message_type", "DescriptorProto"), fmr(5, "enum_type", "EnumDescriptorProto"),
		fmr(6, "service", "ServiceDescriptorProto"), fmr(7, "extension", "FieldDescriptorProto"),
		fm(8, "options", "FileOptions"), f(9, "source_code_info", "raw"),
		fr(10, "public_dependency", "i32"), fr(11, "weak_dependency", "i32"),
		f(12, "syntax", "s"), fe(14, "edition", "Edition"), fr(15, "option_dependency", "path"))
	add("DescriptorProto",
		f(1, "name", "id"), fmr(2, "field", "FieldDescriptorProto"),
		fmr(3, "nested_type", "DescriptorProto"), fmr(4, "enum_type", "EnumDescriptorProto"),
		fmr(5, "extension_range", "ExtensionRange"), fmr(6, "extension", "FieldDescriptorProto"),
		fm(7, "options", "MessageOptions"), fmr(8, "oneof_decl", "OneofDescriptorProto"),
		fmr(9, "reserved_range", "ReservedRange"), fr(10, "reserved_name", "id"),
		fe(11, "visibility", "Visibility"))
	add("ExtensionRange", f(1, "start", "i32"), f(2, "end", "i32"), fm(3, "options", "ExtensionRangeOptions"))
	add("ReservedRange", f(1, "start", "i32"), f(2, "end", "i32"))
	add("EnumReservedRange", f(1, "start", "i32"), f(2, "end", "i32"))
	add("FieldDescriptorProto",
		f(1, "name", "id"), f(2, "extendee", "tn"), f(3, "number", "i32"),
		fe(4, "label", "Label"), fe(5, "type", "Type"), f(6, "type_name", "tn"),
		f(7, "default_value", "s"), fm(8, "options", "FieldOptions"), f(9, "oneof_index", "i32"),
		f(10, "json_name", "s"), f(17, "proto3_optional", "b"))
	add("OneofDescriptorProto", f(1, "name", "id"), fm(2, "options", "OneofOptions"))
	add("EnumDescriptorProto",
		f(1, "name", "id"), fmr(2, "value", "EnumValueDescriptorProto"),
		fm(3, "options", "EnumOptions"), fmr(4, "reserved_range", "EnumReservedRange"),
		fr(5, "reserved_name", "id"), fe(6, "visibility", "Visibility"))
	add("EnumValueDescriptorProto", f(1, "name", "id"), f(2, "number", "i32"), fm(3, "options", "EnumValueOptions"))
	add("ServiceDescriptorProto", f(1, "name", "id"), fmr(2, "method", "MethodDescriptorProto"), fm(3, "options", "ServiceOptions"))
	add("MethodDescriptorProto",
		f(1, "name", "id"), f(2, "input_type", "tn"), f(3, "output_type", "tn"),
		fm(4, "options", "MethodOptions"), f(5, "client_streaming", "b"), f(6, "server_streaming", "b"))
	add("FileOptions",
		f(1, "java_package", "s"), f(8, "java_outer_classname", "s"), fe(9, "optimize_for", "OptimizeMode"),
		f(10, "java_multiple_files", "b"), f(11, "go_package", "s"), f(16, "cc_generic_services", "b"),
		f(17, "java_generic_services", "b"), f(18, "py_generic_services", "b"),
		f(20, "java_generate_equals_and_hash", "b"), f(23, "deprecated", "b"), f(27, "java_string_check_utf8", "b"),
		f(31, "cc_enable_arenas", "b"), f(36, "objc_class_prefix", "s"), f(37, "csharp_namespace", "s"),
		f(39, "swift_prefix", "s"), f(40, "php_class_prefix", "s"), f(41, "php_namespace", "s"),
		f(42, "php_generic_services", "b"), f(44, "php_metadata_namespace", "s"), f(45, "ruby_package", "s"),
		fm(50, "features", "FeatureSet"), fmr(999, "uninterpreted_option", "UninterpretedOption"))
	add("MessageOptions",
		f(1, "message_set_wire_format", "b"), f(2, "no_standard_descriptor_accessor", "b"), f(3, "deprecated", "b"),
		f(7, "map_entry", "b"), f(11, "deprecated_legacy_json_field_conflicts", "b"),
		fm(12, "features", "FeatureSet"), fmr(999, "uninterpreted_option", "UninterpretedOption"))
	add("FieldOptions",
		fe(1, "ctype", "CType"), f(2, "packed", "b"), f(3, "deprecated", "b"), f(5, "lazy", "b"),
		fe(6, "jstype", "JSType"), f(10, "weak", "b"), f(15, "unverified_lazy", "b"),
		f(16, "debug_redact", "b"), fe(17, "retention", "Retention"),
		fer(19, "targets", "Target"), fmr(20, "edition_defaults", "EditionDefault"),
		fm(21, "features", "FeatureSet"), fm(22, "feature_support", "FeatureSupport"),
		fmr(999, "uninterpreted_option", "UninterpretedOption"))
	add("EditionDefault", fe(3, "edition", "Edition"), f(2, "value", "s"))
	add("FeatureSupport", fe(1, "edition_introduced", "Edition"), fe(2, "edition_deprecated", "Edition"),
		f(3, "deprecation_warning", "s"), fe(4, "edition_removed", "Edition"))
	add("OneofOptions", fm(1, "features", "FeatureSet"), fmr(999, "uninterpreted_option", "UninterpretedOption"))
	add("ExtensionRangeOptions",
		fmr(2, "declaration", "ExtDeclaration"), fe(3, "verification", "Verification"),
		fm(50, "features", "FeatureSet"), fmr(999, "uninterpreted_option", "UninterpretedOption"))
	add("ExtDeclaration", f(1, "number", "i32"), f(2, "full_name", "s"), f(3, "type", "s"), f(5, "reserved", "b"), f(6, "repeated", "b"))
	add("EnumOptions",
		f(2, "allow_alias", "b"), f(3, "deprecated", "b"), f(6, "deprecated_legacy_json_field_conflicts", "b"),
		fm(7, "features", "FeatureSet"), fmr(999, "uninterpreted_option", "UninterpretedOption"))
	add("EnumValueOptions",
		f(1, "deprecated", "b"), fm(2, "features", "FeatureSet"), f(3, "debug_redact", "b"),
		fm(4, "feature_support", "FeatureSupport"), fmr(999, "uninterpreted_option", "UninterpretedOption"))
	add("ServiceOptions", f(33, "deprecated", "b"), fm(34, "features", "FeatureSet"), fmr(999, "uninterpreted_option", "UninterpretedOption"))
	add("MethodOptions",
		f(33, "deprecated", "b"), fe(34, "idempotency_level", "Idempotency"),
		fm(35, "features", "FeatureSet"), fmr(999, "uninterpreted_option", "UninterpretedOption"))
	add("FeatureSet",
		fe(1, "field_presence", "FieldPresence"), fe(2, "enum_type", "EnumType"),
		fe(3, "repeated_field_encoding", "RepEnc"), fe(4, "utf8_validation", "Utf8"),
		fe(5, "message_encoding", "MsgEnc"), fe(6, "json_format", "JsonFmt"),
		fe(7, "enforce_naming_style", "Naming"), fe(8, "default_symbol_visibility", "DefVis"))
	add("UninterpretedOption",
		fmr(2, "name", "NamePart"), f(3, "identifier_value", "s"), f(4, "positive_int_value", "u64"),
		f(5, "negative_int_value", "i64"), f(6, "double_value", "dbl"), f(7, "string_value", "bytes"),
		f(8, "aggregate_value", "s"))
	add("NamePart", f(1, "name_part", "s"), f(2, "is_extension", "b"))
}

var (
	reProtoID   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
	reProtoPkg  = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$`)
	reProtoTN   = regexp.MustCompile(`^\.?[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$`)
	reProtoPath = regexp.MustCompile(`^[A-Za-z0-9_./+\-@]+\.proto$`)
	reProtoFn   = regexp.MustCompile(`(_proto_init|_proto_rawDescGZIP|_proto_rawDescGZIP\.func\d+|_proto_rawDescData)$`)
)

type pExtItem struct {
	fn  uint64
	wt  uint64
	uv  uint64
	raw []byte
}

type pMsg map[string]any

func (m pMsg) str(k string) string {
	v, _ := m[k].(string)
	return v
}
func (m pMsg) i64(k string) (int64, bool) {
	v, ok := m[k].(int64)
	return v, ok
}
func (m pMsg) boolv(k string) bool {
	v, _ := m[k].(bool)
	return v
}
func (m pMsg) sub(k string) pMsg {
	v, _ := m[k].(pMsg)
	return v
}
func (m pMsg) msgs(k string) []pMsg {
	v, _ := m[k].([]pMsg)
	return v
}
func (m pMsg) strs(k string) []string {
	v, _ := m[k].([]string)
	return v
}
func (m pMsg) i64s(k string) []int64 {
	v, _ := m[k].([]int64)
	return v
}
func (m pMsg) exts() []pExtItem {
	v, _ := m["_ext"].([]pExtItem)
	return v
}

func pReadVarint(buf []byte, pos, end int) (uint64, int, error) {
	var r uint64
	var shift uint
	for {
		if pos >= end {
			return 0, pos, errors.New("varint overruns buffer")
		}
		b := buf[pos]
		pos++
		r |= uint64(b&0x7f) << shift
		if b < 0x80 {
			return r, pos, nil
		}
		shift += 7
		if shift > 63 {
			return 0, pos, errors.New("varint too long")
		}
	}
}

func pCheckUTF8(raw []byte, allowWS bool) (string, error) {
	if !utf8.Valid(raw) {
		return "", errors.New("invalid utf-8")
	}
	s := string(raw)
	for _, r := range s {
		if r == 0 || (r < 0x20 && !(allowWS && (r == '\n' || r == '\t' || r == '\r'))) || r == 0x7f {
			return "", errors.New("control char in string")
		}
	}
	return s, nil
}

func pSigned(v uint64, nbits int) (int64, error) {
	sv := int64(v)
	if nbits == 32 && (sv < math.MinInt32 || sv > math.MaxInt32) {
		return 0, errors.New("int32 out of range")
	}
	return sv, nil
}

func pDecodeScalar(typ, ref string, v uint64) (any, error) {
	switch typ {
	case "b":
		if v > 1 {
			return nil, errors.New("bad bool")
		}
		return v == 1, nil
	case "i32":
		return pSigned(v, 32)
	case "i64":
		return int64(v), nil
	case "u32":
		if v > math.MaxUint32 {
			return nil, errors.New("u32 overflow")
		}
		return v, nil
	case "u64":
		return v, nil
	case "enum":
		sv, err := pSigned(v, 32)
		if err != nil {
			return nil, err
		}
		tab := protoEnums[ref]
		if _, ok := tab[sv]; !ok {
			if protoStrictEnums[ref] || sv < 0 {
				return nil, errors.New("bad enum value for " + ref)
			}
		}
		return sv, nil
	}
	return nil, errors.New("bad scalar type")
}

func pParseField(buf []byte, pos, end int, mt string, out pMsg, depth int) (uint64, int, error) {
	tag, p, err := pReadVarint(buf, pos, end)
	if err != nil {
		return 0, pos, err
	}
	fn := tag >> 3
	wt := tag & 7
	if fn == 0 || wt == 3 || wt == 4 || wt == 6 || wt == 7 {
		return 0, pos, errors.New("bad tag")
	}
	spec, ok := protoSchema[mt][fn]
	if !ok {
		if (protoExtOK[mt] || protoLenientExtra[mt]) && fn >= 1 && fn <= protoMaxField {
			var item pExtItem
			item.fn, item.wt = fn, wt
			switch wt {
			case 0:
				item.uv, p, err = pReadVarint(buf, p, end)
				if err != nil {
					return 0, pos, err
				}
			case 1:
				if p+8 > end {
					return 0, pos, errors.New("fixed64 overrun")
				}
				item.raw = append([]byte(nil), buf[p:p+8]...)
				p += 8
			case 5:
				if p+4 > end {
					return 0, pos, errors.New("fixed32 overrun")
				}
				item.raw = append([]byte(nil), buf[p:p+4]...)
				p += 4
			case 2:
				ln, np, err := pReadVarint(buf, p, end)
				if err != nil || ln > uint64(end-np) {
					return 0, pos, errors.New("ext length overrun")
				}
				p = np
				item.raw = append([]byte(nil), buf[p:p+int(ln)]...)
				p += int(ln)
			}
			cur, _ := out["_ext"].([]pExtItem)
			out["_ext"] = append(cur, item)
			return fn, p, nil
		}
		return 0, pos, fmt.Errorf("unknown field %d in %s", fn, mt)
	}

	isVarint := spec.typ == "b" || spec.typ == "i32" || spec.typ == "i64" || spec.typ == "u32" || spec.typ == "u64" || spec.typ == "enum"
	appendVal := func(val any) {
		if !spec.rep {
			out[spec.name] = val
			return
		}
		switch spec.typ {
		case "msg":
			cur, _ := out[spec.name].([]pMsg)
			out[spec.name] = append(cur, val.(pMsg))
		case "i32", "i64", "enum":
			cur, _ := out[spec.name].([]int64)
			out[spec.name] = append(cur, val.(int64))
		case "s", "id", "tn", "path", "pkg":
			cur, _ := out[spec.name].([]string)
			out[spec.name] = append(cur, val.(string))
		default:
			cur, _ := out[spec.name].([]any)
			out[spec.name] = append(cur, val)
		}
	}

	if isVarint {
		if wt == 0 {
			v, np, err := pReadVarint(buf, p, end)
			if err != nil {
				return 0, pos, err
			}
			p = np
			dv, err := pDecodeScalar(spec.typ, spec.ref, v)
			if err != nil {
				return 0, pos, err
			}
			appendVal(dv)
		} else if wt == 2 && spec.rep {
			ln, np, err := pReadVarint(buf, p, end)
			if err != nil || ln > uint64(end-np) {
				return 0, pos, errors.New("packed overrun")
			}
			p = np
			q := p + int(ln)
			for p < q {
				v, np2, err := pReadVarint(buf, p, q)
				if err != nil {
					return 0, pos, err
				}
				p = np2
				dv, err := pDecodeScalar(spec.typ, spec.ref, v)
				if err != nil {
					return 0, pos, err
				}
				appendVal(dv)
			}
		} else {
			return 0, pos, errors.New("wire type mismatch")
		}
	} else if spec.typ == "dbl" {
		if wt != 1 || p+8 > end {
			return 0, pos, errors.New("bad double")
		}
		appendVal(math.Float64frombits(binary.LittleEndian.Uint64(buf[p:])))
		p += 8
	} else {
		if wt != 2 {
			return 0, pos, errors.New("wire type mismatch")
		}
		ln, np, err := pReadVarint(buf, p, end)
		if err != nil || ln > uint64(end-np) {
			return 0, pos, errors.New("length overrun")
		}
		p = np
		raw := buf[p : p+int(ln)]
		q := p + int(ln)
		switch spec.typ {
		case "msg":
			if depth >= protoMaxDepth {
				return 0, pos, errors.New("too deep")
			}
			sub := make(pMsg)
			sp := p
			for sp < q {
				_, nsp, err := pParseField(buf, sp, q, spec.ref, sub, depth+1)
				if err != nil {
					return 0, pos, err
				}
				sp = nsp
			}
			appendVal(sub)
		case "bytes", "raw":
			appendVal(append([]byte(nil), raw...))
		default:
			s, err := pCheckUTF8(raw, spec.typ == "s")
			if err != nil {
				return 0, pos, err
			}
			switch spec.typ {
			case "id":
				if !reProtoID.MatchString(s) {
					return 0, pos, errors.New("bad identifier")
				}
			case "pkg":
				if !reProtoPkg.MatchString(s) {
					return 0, pos, errors.New("bad package")
				}
			case "tn":
				if !reProtoTN.MatchString(s) {
					return 0, pos, errors.New("bad type name")
				}
			case "path":
				if !reProtoPath.MatchString(s) {
					return 0, pos, errors.New("bad path")
				}
			}
			appendVal(s)
		}
		p = q
	}
	return fn, p, nil
}

type pScanRes struct {
	tree      pMsg
	start     int
	end       int
	boundary  string
	reason    string
	lastField uint64
}

func pMergeTree(dst, src pMsg) {
	for k, v := range src {
		switch sv := v.(type) {
		case []pMsg:
			cur, _ := dst[k].([]pMsg)
			dst[k] = append(cur, sv...)
		case []string:
			cur, _ := dst[k].([]string)
			dst[k] = append(cur, sv...)
		case []int64:
			cur, _ := dst[k].([]int64)
			dst[k] = append(cur, sv...)
		case []pExtItem:
			cur, _ := dst[k].([]pExtItem)
			dst[k] = append(cur, sv...)
		default:
			dst[k] = v
		}
	}
}

func pScanFile(buf []byte, start, limit int) *pScanRes {
	if limit > len(buf) {
		limit = len(buf)
	}
	pos := start
	tree := make(pMsg)
	var last uint64
	reason := "end of buffer"
	for pos < limit {
		tag, _, err := pReadVarint(buf, pos, limit)
		if err != nil {
			reason = err.Error()
			break
		}
		fn := tag >> 3
		if last == 0 && fn != 1 {
			reason = "first field is not name"
			break
		}
		if fn < last {
			reason = fmt.Sprintf("top-level field order regression %d<%d", fn, last)
			break
		}
		if last == 14 && fn != 15 {
			reason = "field after edition"
			break
		}
		if last == 15 && fn != 15 {
			reason = "field after option_dependency"
			break
		}
		if fn == 14 && tree.str("syntax") != "editions" {
			reason = "edition without syntax=editions"
			break
		}
		if fn == 15 && tree.str("syntax") != "editions" {
			reason = "option_dependency without editions"
			break
		}
		if last == 12 && fn != 14 && fn != 15 {
			reason = "only edition may follow syntax"
			break
		}
		if (fn == 10 || fn == 11) && (tag&7) != 0 {
			reason = "packed public/weak dependency"
			break
		}
		trial := make(pMsg)
		_, npos, err := pParseField(buf, pos, limit, "FileDescriptorProto", trial, 0)
		if err != nil {
			reason = err.Error()
			break
		}
		if fn == 10 || fn == 11 {
			idxList := trial.i64s(protoSchema["FileDescriptorProto"][fn].name)
			deps := tree.strs("dependency")
			if len(idxList) == 0 || idxList[0] < 0 || int(idxList[0]) >= len(deps) {
				reason = "dependency index out of range"
				break
			}
		}
		if fn == 14 {
			ed, _ := trial.i64("edition")
			if _, ok := protoEnums["Edition"][ed]; !ok {
				reason = "unknown edition"
				break
			}
		}
		if fn == 12 {
			syn := trial.str("syntax")
			if syn != "proto2" && syn != "proto3" && syn != "editions" {
				reason = "bad syntax string"
				break
			}
		}
		if fn == 1 && !strings.HasSuffix(trial.str("name"), ".proto") {
			reason = "name not .proto"
			break
		}
		pMergeTree(tree, trial)
		pos = npos
		last = fn
	}
	if last == 0 {
		return nil
	}
	boundary := "field_boundary"
	switch last {
	case 14:
		boundary = "edition_end"
	case 12:
		boundary = "syntax_end"
	case 15:
		boundary = "option_dependency_end"
	}
	return &pScanRes{tree: tree, start: start, end: pos, boundary: boundary, reason: reason, lastField: last}
}

func pAcceptScan(r *pScanRes) bool {
	if _, ok := r.tree["syntax"]; ok {
		return true
	}
	return len(r.tree.msgs("message_type")) > 0 || len(r.tree.msgs("enum_type")) > 0 ||
		len(r.tree.msgs("service")) > 0 || len(r.tree.msgs("extension")) > 0
}

func isProtoPathByte(c byte) bool {
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
		c == '_' || c == '.' || c == '/' || c == '+' || c == '-' || c == '@'
}

func pFindCandidates(data []byte) []int {
	var cands []int
	n := len(data)
	for i := 0; i < n-8; i++ {
		if data[i] != 0x0a {
			continue
		}
		var ln, hdr int
		if data[i+1] >= 5 && data[i+1] < 0x80 {
			ln = int(data[i+1])
			hdr = 2
		} else if data[i+1] >= 0x80 && i+2 < n && data[i+2] >= 1 && data[i+2] < 0x80 {
			ln = int(data[i+1]&0x7f) | (int(data[i+2]) << 7)
			if ln < 128 || ln > 300 {
				continue
			}
			hdr = 3
		} else {
			continue
		}
		end := i + hdr + ln
		if end > n || ln < 6 {
			continue
		}
		if !bytes.HasSuffix(data[end-6:end], []byte(".proto")) {
			continue
		}
		ok := true
		for j := i + hdr; j < end; j++ {
			if !isProtoPathByte(data[j]) {
				ok = false
				break
			}
		}
		if ok {
			cands = append(cands, i)
		}
	}
	return cands
}

// ---------------------------------------------------------------------------
// ARM64 adrp+add/movz/movk/orr decoder for rawDesc length cross-check
// ---------------------------------------------------------------------------

type asmEvent struct {
	kind string
	idx  int
	reg  int
	val  uint64
}

func arm64Bitmask(n, imms, immr uint32, size int) (uint64, bool) {
	v := ((n << 6) | (^imms & 0x3f))
	ln := bits.Len32(v) - 1
	if ln < 1 {
		return 0, false
	}
	esize := 1 << ln
	if esize > size {
		return 0, false
	}
	levels := uint32(esize - 1)
	s := imms & levels
	r := immr & levels
	if s == levels {
		return 0, false
	}
	w := (uint64(1) << (s + 1)) - 1
	emask := (uint64(1) << esize) - 1
	if esize == 64 {
		emask = ^uint64(0)
	}
	elem := ((w >> r) | (w << (uint32(esize) - r))) & emask
	var out uint64
	for i := 0; i < size/esize; i++ {
		out |= elem << (i * esize)
	}
	return out, true
}

func arm64Scan(code []byte, va uint64) []asmEvent {
	regs := make(map[int]uint64)
	var events []asmEvent
	for i := 0; i+4 <= len(code); i += 4 {
		w := binary.LittleEndian.Uint32(code[i:])
		pc := va + uint64(i)
		rd := int(w & 31)
		idx := i / 4
		switch {
		case (w & 0x9f000000) == 0x90000000: // adrp
			immlo := int64((w >> 29) & 3)
			immhi := int64((w >> 5) & 0x7ffff)
			imm := (immhi << 2) | immlo
			if imm&(1<<20) != 0 {
				imm -= 1 << 21
			}
			regs[rd] = uint64(int64(pc&^0xfff) + (imm << 12))
		case (w & 0xff800000) == 0x91000000: // add xd, xn, #imm
			rn := int((w >> 5) & 31)
			imm := uint64((w >> 10) & 0xfff)
			if (w>>22)&1 != 0 {
				imm <<= 12
			}
			if base, ok := regs[rn]; ok && rn != 31 && rd != 31 {
				regs[rd] = base + imm
				events = append(events, asmEvent{kind: "ptr", idx: idx, reg: rd, val: regs[rd]})
			} else {
				delete(regs, rd)
			}
		case (w & 0x7f800000) == 0x52800000: // movz
			val := uint64((w>>5)&0xffff) << (16 * ((w >> 21) & 3))
			regs[rd] = val
			events = append(events, asmEvent{kind: "const", idx: idx, reg: rd, val: val})
		case (w & 0x7f800000) == 0x72800000: // movk
			sh := 16 * ((w >> 21) & 3)
			cur := regs[rd]
			val := (cur &^ (uint64(0xffff) << sh)) | (uint64((w>>5)&0xffff) << sh)
			regs[rd] = val
			events = append(events, asmEvent{kind: "const", idx: idx, reg: rd, val: val})
		case (w&0x7f800000) == 0x32000000 && ((w>>5)&31) == 31: // orr rd, wzr/xzr, #bitmask
			sz := 32
			if w>>31 != 0 {
				sz = 64
			}
			if val, ok := arm64Bitmask((w>>22)&1, (w>>10)&0x3f, (w>>16)&0x3f, sz); ok {
				regs[rd] = val
				events = append(events, asmEvent{kind: "const", idx: idx, reg: rd, val: val})
			} else {
				delete(regs, rd)
			}
		case (w & 0xffe0ffe0) == 0xaa0003e0: // mov xd, xm
			rm := int((w >> 16) & 31)
			if v, ok := regs[rm]; ok {
				regs[rd] = v
			} else {
				delete(regs, rd)
			}
		default:
			if _, ok := regs[rd]; ok && (w&0x1f000000) != 0x0b000000 {
				top := w & 0xff000000
				if top == 0xf9000000 || top == 0xb9000000 || top == 0x39000000 {
					if w&0x00400000 != 0 {
						delete(regs, rd)
					}
				} else if top == 0xaa000000 || top == 0xcb000000 || top == 0x8b000000 {
					delete(regs, rd)
				}
			}
		}
	}
	return events
}

// ---------------------------------------------------------------------------
// Registry & .proto renderer
// ---------------------------------------------------------------------------

type pRegistry struct {
	syms  map[string]bool
	msgs  map[string]pMsg
	enums map[string]pMsg
	exts  map[string]map[int64]struct {
		full string
		f    pMsg
	}
}

func newPRegistry() *pRegistry {
	return &pRegistry{
		syms:  make(map[string]bool),
		msgs:  make(map[string]pMsg),
		enums: make(map[string]pMsg),
		exts: make(map[string]map[int64]struct {
			full string
			f    pMsg
		}),
	}
}

func pJoin(scope, name string) string {
	if scope == "" {
		return name
	}
	return scope + "." + name
}

func (r *pRegistry) addFile(tree pMsg) {
	pkg := tree.str("package")
	if pkg != "" {
		parts := strings.Split(pkg, ".")
		for i := 1; i <= len(parts); i++ {
			r.syms[strings.Join(parts[:i], ".")] = true
		}
	}
	for _, m := range tree.msgs("message_type") {
		r.walkMsg(m, pkg)
	}
	for _, e := range tree.msgs("enum_type") {
		full := pJoin(pkg, e.str("name"))
		r.syms[full] = true
		r.enums[full] = e
	}
	for _, s := range tree.msgs("service") {
		r.syms[pJoin(pkg, s.str("name"))] = true
	}
	for _, x := range tree.msgs("extension") {
		r.addExt(x, pkg)
	}
}

func (r *pRegistry) addExt(x pMsg, scope string) {
	ext := strings.TrimPrefix(x.str("extendee"), ".")
	num, ok := x.i64("number")
	if ext != "" && ok {
		if r.exts[ext] == nil {
			r.exts[ext] = make(map[int64]struct {
				full string
				f    pMsg
			})
		}
		r.exts[ext][num] = struct {
			full string
			f    pMsg
		}{full: pJoin(scope, x.str("name")), f: x}
	}
}

func (r *pRegistry) walkMsg(m pMsg, scope string) {
	full := pJoin(scope, m.str("name"))
	r.syms[full] = true
	r.msgs[full] = m
	for _, n := range m.msgs("nested_type") {
		r.walkMsg(n, full)
	}
	for _, e := range m.msgs("enum_type") {
		ef := pJoin(full, e.str("name"))
		r.syms[ef] = true
		r.enums[ef] = e
	}
	for _, x := range m.msgs("extension") {
		r.addExt(x, full)
	}
}

func (r *pRegistry) resolve(name, scope string) string {
	first := name
	if dot := strings.IndexByte(name, '.'); dot >= 0 {
		first = name[:dot]
	}
	sc := scope
	for {
		base := pJoin(sc, first)
		if r.syms[base] {
			return pJoin(sc, name)
		}
		if sc == "" {
			return ""
		}
		if dot := strings.LastIndexByte(sc, '.'); dot >= 0 {
			sc = sc[:dot]
		} else {
			sc = ""
		}
	}
}

func (r *pRegistry) short(target, scope string) string {
	t := strings.TrimPrefix(target, ".")
	parts := strings.Split(t, ".")
	if _, ok := r.msgs[t]; !ok {
		if _, ok2 := r.enums[t]; !ok2 {
			for i := 1; i <= len(parts); i++ {
				r.syms[strings.Join(parts[:i], ".")] = true
			}
		}
	}
	for k := len(parts) - 1; k >= 0; k-- {
		cand := strings.Join(parts[k:], ".")
		if r.resolve(cand, scope) == t {
			return cand
		}
	}
	return "." + t
}

var pScalarNames = map[int64]string{
	1: "double", 2: "float", 3: "int64", 4: "uint64", 5: "int32", 6: "fixed64", 7: "fixed32",
	8: "bool", 9: "string", 12: "bytes", 13: "uint32", 15: "sfixed32", 16: "sfixed64",
	17: "sint32", 18: "sint64",
}

var pEditionText = map[int64]string{1000: "2023", 1001: "2024", 9999: "UNSTABLE", 998: "2023", 999: "2023"}

func pQStr(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, ch := range s {
		switch ch {
		case '\\':
			b.WriteString(`\\`)
		case '"':
			b.WriteString(`\"`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if ch < 0x20 || ch == 0x7f {
				fmt.Fprintf(&b, `\%03o`, ch)
			} else {
				b.WriteRune(ch)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}

func pQBytes(raw []byte) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, c := range raw {
		switch c {
		case 0x5c:
			b.WriteString(`\\`)
		case 0x22:
			b.WriteString(`\"`)
		case 0x0a:
			b.WriteString(`\n`)
		case 0x0d:
			b.WriteString(`\r`)
		case 0x09:
			b.WriteString(`\t`)
		default:
			if c >= 0x20 && c < 0x7f {
				b.WriteByte(c)
			} else {
				fmt.Fprintf(&b, `\%03o`, c)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}

func pJSONNameDefault(name string) string {
	var b strings.Builder
	up := false
	for i := 0; i < len(name); i++ {
		c := name[i]
		if c == '_' {
			up = true
		} else if up {
			if c >= 'a' && c <= 'z' {
				c -= 32
			}
			b.WriteByte(c)
			up = false
		} else {
			b.WriteByte(c)
		}
	}
	return b.String()
}

func pScalarText(typ, ref string, v any) string {
	switch typ {
	case "b":
		if bv, _ := v.(bool); bv {
			return "true"
		}
		return "false"
	case "s":
		sv, _ := v.(string)
		return pQStr(sv)
	case "bytes":
		bv, _ := v.([]byte)
		return pQBytes(bv)
	case "enum":
		ev, _ := v.(int64)
		if s, ok := protoEnums[ref][ev]; ok {
			return s
		}
		return strconv.FormatInt(ev, 10)
	default:
		return fmt.Sprint(v)
	}
}

func pRawValue(item pExtItem) string {
	if item.wt == 0 {
		return strconv.FormatUint(item.uv, 10)
	}
	if item.wt == 2 {
		return pQBytes(item.raw)
	}
	rev := make([]byte, len(item.raw))
	for i := range item.raw {
		rev[len(item.raw)-1-i] = item.raw[i]
	}
	return fmt.Sprintf("0x%x", rev)
}

func pAggregate(mt string, d pMsg) string {
	nums := make([]uint64, 0, len(protoSchema[mt]))
	for fn := range protoSchema[mt] {
		nums = append(nums, fn)
	}
	sort.Slice(nums, func(i, j int) bool { return nums[i] < nums[j] })
	var parts []string
	for _, fn := range nums {
		sp := protoSchema[mt][fn]
		raw, ok := d[sp.name]
		if !ok {
			continue
		}
		if sp.rep {
			switch vv := raw.(type) {
			case []pMsg:
				for _, v := range vv {
					parts = append(parts, sp.name+" "+pAggregate(sp.ref, v))
				}
			case []int64:
				for _, v := range vv {
					parts = append(parts, sp.name+": "+pScalarText(sp.typ, sp.ref, v))
				}
			case []string:
				for _, v := range vv {
					parts = append(parts, sp.name+": "+pScalarText(sp.typ, sp.ref, v))
				}
			case []any:
				for _, v := range vv {
					if sp.typ == "msg" {
						parts = append(parts, sp.name+" "+pAggregate(sp.ref, v.(pMsg)))
					} else {
						parts = append(parts, sp.name+": "+pScalarText(sp.typ, sp.ref, v))
					}
				}
			}
		} else {
			if sp.typ == "msg" {
				parts = append(parts, sp.name+" "+pAggregate(sp.ref, raw.(pMsg)))
			} else {
				parts = append(parts, sp.name+": "+pScalarText(sp.typ, sp.ref, raw))
			}
		}
	}
	for _, ex := range d.exts() {
		parts = append(parts, fmt.Sprintf("%d: %s", ex.fn, pRawValue(ex)))
	}
	if len(parts) == 0 {
		return "{}"
	}
	return "{ " + strings.Join(parts, " ") + " }"
}

func pDecodeTyped(reg *pRegistry, ftype int64, tname string, item pExtItem) []string {
	if item.wt == 2 && (ftype >= 1 && ftype <= 8 || ftype >= 13 && ftype <= 18) {
		var res []string
		switch ftype {
		case 1, 6, 16:
			for i := 0; i+8 <= len(item.raw); i += 8 {
				res = append(res, pDecodeTyped(reg, ftype, tname, pExtItem{wt: 1, raw: item.raw[i : i+8]})...)
			}
		case 2, 7, 15:
			for i := 0; i+4 <= len(item.raw); i += 4 {
				res = append(res, pDecodeTyped(reg, ftype, tname, pExtItem{wt: 5, raw: item.raw[i : i+4]})...)
			}
		default:
			p := 0
			for p < len(item.raw) {
				x, np, err := pReadVarint(item.raw, p, len(item.raw))
				if err != nil {
					break
				}
				p = np
				res = append(res, pDecodeTyped(reg, ftype, tname, pExtItem{wt: 0, uv: x})...)
			}
		}
		return res
	}
	switch ftype {
	case 10, 11:
		return []string{pMessageText(reg, strings.TrimPrefix(tname, "."), item.raw)}
	case 9:
		return []string{pQStr(string(item.raw))}
	case 12:
		return []string{pQBytes(item.raw)}
	case 8:
		if item.uv != 0 {
			return []string{"true"}
		}
		return []string{"false"}
	case 14:
		sv := int64(int32(item.uv))
		if e, ok := reg.enums[strings.TrimPrefix(tname, ".")]; ok {
			for _, ev := range e.msgs("value") {
				if n, _ := ev.i64("number"); n == sv {
					return []string{ev.str("name")}
				}
			}
		}
		return []string{strconv.FormatInt(sv, 10)}
	case 3:
		return []string{strconv.FormatInt(int64(item.uv), 10)}
	case 5:
		return []string{strconv.FormatInt(int64(int32(item.uv)), 10)}
	case 4, 13:
		return []string{strconv.FormatUint(item.uv, 10)}
	case 17, 18:
		zz := int64(item.uv>>1) ^ -int64(item.uv&1)
		return []string{strconv.FormatInt(zz, 10)}
	case 1:
		if len(item.raw) == 8 {
			return []string{strconv.FormatFloat(math.Float64frombits(binary.LittleEndian.Uint64(item.raw)), 'g', -1, 64)}
		}
	case 2:
		if len(item.raw) == 4 {
			return []string{strconv.FormatFloat(float64(math.Float32frombits(binary.LittleEndian.Uint32(item.raw))), 'g', -1, 32)}
		}
	case 6:
		if len(item.raw) == 8 {
			return []string{strconv.FormatUint(binary.LittleEndian.Uint64(item.raw), 10)}
		}
	case 16:
		if len(item.raw) == 8 {
			return []string{strconv.FormatInt(int64(binary.LittleEndian.Uint64(item.raw)), 10)}
		}
	case 7:
		if len(item.raw) == 4 {
			return []string{strconv.FormatUint(uint64(binary.LittleEndian.Uint32(item.raw)), 10)}
		}
	case 15:
		if len(item.raw) == 4 {
			return []string{strconv.FormatInt(int64(int32(binary.LittleEndian.Uint32(item.raw))), 10)}
		}
	}
	return []string{pRawValue(item)}
}

func pMessageText(reg *pRegistry, full string, raw []byte) string {
	byNum := make(map[int64]pMsg)
	if m, ok := reg.msgs[full]; ok {
		for _, f := range m.msgs("field") {
			if n, ok := f.i64("number"); ok {
				byNum[n] = f
			}
		}
	}
	pos := 0
	end := len(raw)
	var parts []string
	for pos < end {
		tag, np, err := pReadVarint(raw, pos, end)
		if err != nil {
			return pQBytes(raw)
		}
		pos = np
		fn, wt := tag>>3, tag&7
		if fn == 0 {
			return pQBytes(raw)
		}
		item := pExtItem{fn: fn, wt: wt}
		switch wt {
		case 0:
			item.uv, pos, err = pReadVarint(raw, pos, end)
			if err != nil {
				return pQBytes(raw)
			}
		case 1:
			if pos+8 > end {
				return pQBytes(raw)
			}
			item.raw = raw[pos : pos+8]
			pos += 8
		case 5:
			if pos+4 > end {
				return pQBytes(raw)
			}
			item.raw = raw[pos : pos+4]
			pos += 4
		case 2:
			ln, np2, err := pReadVarint(raw, pos, end)
			if err != nil || ln > uint64(end-np2) {
				return pQBytes(raw)
			}
			pos = np2
			item.raw = raw[pos : pos+int(ln)]
			pos += int(ln)
		default:
			return pQBytes(raw)
		}
		f, ok := byNum[int64(fn)]
		if !ok {
			parts = append(parts, fmt.Sprintf("%d: %s", fn, pRawValue(item)))
			continue
		}
		ft, ok := f.i64("type")
		if !ok {
			if f.str("type_name") != "" {
				ft = 11
			} else {
				ft = 9
			}
		}
		vals := pDecodeTyped(reg, ft, f.str("type_name"), item)
		for _, s := range vals {
			if ft == 10 || ft == 11 {
				parts = append(parts, f.str("name")+" "+s)
			} else {
				parts = append(parts, f.str("name")+": "+s)
			}
		}
	}
	if len(parts) == 0 {
		return "{}"
	}
	return "{ " + strings.Join(parts, " ") + " }"
}

type pKV struct{ k, v string }

func pRenderOptions(reg *pRegistry, mt string, d pMsg, skip map[string]bool) []pKV {
	if d == nil {
		return nil
	}
	nums := make([]uint64, 0, len(protoSchema[mt]))
	for fn := range protoSchema[mt] {
		nums = append(nums, fn)
	}
	sort.Slice(nums, func(i, j int) bool { return nums[i] < nums[j] })
	var res []pKV
	for _, fn := range nums {
		sp := protoSchema[mt][fn]
		if skip[sp.name] || sp.name == "uninterpreted_option" {
			continue
		}
		raw, ok := d[sp.name]
		if !ok {
			continue
		}
		emitOne := func(v any) {
			if sp.typ == "msg" && sp.ref == "FeatureSet" {
				for _, kv := range pRenderOptions(reg, "FeatureSet", v.(pMsg), nil) {
					res = append(res, pKV{"features." + kv.k, kv.v})
				}
			} else if sp.typ == "msg" {
				res = append(res, pKV{sp.name, pAggregate(sp.ref, v.(pMsg))})
			} else {
				res = append(res, pKV{sp.name, pScalarText(sp.typ, sp.ref, v)})
			}
		}
		if sp.rep {
			switch vv := raw.(type) {
			case []pMsg:
				for _, v := range vv {
					emitOne(v)
				}
			case []int64:
				for _, v := range vv {
					emitOne(v)
				}
			case []string:
				for _, v := range vv {
					emitOne(v)
				}
			}
		} else {
			emitOne(raw)
		}
	}
	if protoExtOK[mt] {
		known := reg.exts["google.protobuf."+mt]
		for _, ex := range d.exts() {
			ent, ok := known[int64(ex.fn)]
			if !ok {
				res = append(res, pKV{fmt.Sprintf("(unresolved_option_%d)", ex.fn), pRawValue(ex)})
				continue
			}
			ft, hasT := ent.f.i64("type")
			if !hasT {
				if ent.f.str("type_name") != "" {
					ft = 11
				} else {
					ft = 9
				}
			}
			for _, s := range pDecodeTyped(reg, ft, ent.f.str("type_name"), ex) {
				res = append(res, pKV{"(" + ent.full + ")", s})
			}
		}
	}
	return res
}

type pFileRenderer struct {
	tree    pMsg
	reg     *pRegistry
	header  []string
	pkg     string
	kind    string
	edition string
	lines   []string
}

func newPFileRenderer(tree pMsg, reg *pRegistry, header []string) *pFileRenderer {
	syn := tree.str("syntax")
	if syn == "" {
		syn = "proto2"
	}
	fr := &pFileRenderer{tree: tree, reg: reg, header: header, pkg: tree.str("package"), kind: syn}
	if syn == "editions" {
		ed, ok := tree.i64("edition")
		if !ok {
			ed = 1000
		}
		if s, ok := pEditionText[ed]; ok {
			fr.edition = s
		} else {
			fr.edition = "2023"
		}
	}
	return fr
}

func (r *pFileRenderer) emit(ind int, text string) {
	line := strings.Repeat("  ", ind) + text
	r.lines = append(r.lines, strings.TrimRight(line, " "))
}

func (r *pFileRenderer) ranges(rs []pMsg, exclEnd bool) string {
	var out []string
	for _, m := range rs {
		s, _ := m.i64("start")
		e, _ := m.i64("end")
		if exclEnd {
			e--
		}
		if e == s {
			out = append(out, strconv.FormatInt(s, 10))
		} else if e >= protoMaxField {
			out = append(out, fmt.Sprintf("%d to max", s))
		} else {
			out = append(out, fmt.Sprintf("%d to %d", s, e))
		}
	}
	return strings.Join(out, ", ")
}

func (r *pFileRenderer) optStmts(ind int, mt string, d pMsg, skip map[string]bool) {
	for _, kv := range pRenderOptions(r.reg, mt, d, skip) {
		r.emit(ind, fmt.Sprintf("option %s = %s;", kv.k, kv.v))
	}
}

func (r *pFileRenderer) render() string {
	for _, h := range r.header {
		r.emit(0, "// "+h)
	}
	r.emit(0, "")
	if r.kind == "editions" {
		r.emit(0, fmt.Sprintf(`edition = "%s";`, r.edition))
	} else {
		r.emit(0, fmt.Sprintf(`syntax = "%s";`, r.kind))
	}
	r.emit(0, "")
	if r.pkg != "" {
		r.emit(0, fmt.Sprintf("package %s;", r.pkg))
		r.emit(0, "")
	}
	deps := r.tree.strs("dependency")
	pub := make(map[int64]bool)
	for _, v := range r.tree.i64s("public_dependency") {
		pub[v] = true
	}
	weak := make(map[int64]bool)
	for _, v := range r.tree.i64s("weak_dependency") {
		weak[v] = true
	}
	for i, d := range deps {
		mod := ""
		if pub[int64(i)] {
			mod = "public "
		} else if weak[int64(i)] {
			mod = "weak "
		}
		r.emit(0, fmt.Sprintf(`import %s"%s";`, mod, d))
	}
	optDeps := r.tree.strs("option_dependency")
	for _, d := range optDeps {
		r.emit(0, fmt.Sprintf(`import option "%s";`, d))
	}
	if len(deps) > 0 || len(optDeps) > 0 {
		r.emit(0, "")
	}
	if opts := r.tree.sub("options"); opts != nil {
		n0 := len(r.lines)
		r.optStmts(0, "FileOptions", opts, nil)
		if len(r.lines) > n0 {
			r.emit(0, "")
		}
	}
	for _, e := range r.tree.msgs("enum_type") {
		r.renderEnum(e, 0)
		r.emit(0, "")
	}
	for _, m := range r.tree.msgs("message_type") {
		r.renderMsg(m, 0, r.pkg)
		r.emit(0, "")
	}
	r.renderExtends(r.tree.msgs("extension"), 0, r.pkg)
	for _, s := range r.tree.msgs("service") {
		r.renderService(s, 0)
		r.emit(0, "")
	}
	for len(r.lines) > 0 && r.lines[len(r.lines)-1] == "" {
		r.lines = r.lines[:len(r.lines)-1]
	}
	return strings.Join(r.lines, "\n") + "\n"
}

func (r *pFileRenderer) visPrefix(m pMsg) string {
	if r.kind != "editions" {
		return ""
	}
	v, _ := m.i64("visibility")
	if v == 1 {
		return "local "
	}
	if v == 2 {
		return "export "
	}
	return ""
}

func (r *pFileRenderer) reservedNames(names []string) string {
	if r.kind == "editions" {
		return strings.Join(names, ", ")
	}
	quoted := make([]string, len(names))
	for i, n := range names {
		quoted[i] = pQStr(n)
	}
	return strings.Join(quoted, ", ")
}

func (r *pFileRenderer) renderEnum(e pMsg, ind int) {
	r.emit(ind, fmt.Sprintf("%senum %s {", r.visPrefix(e), e.str("name")))
	r.optStmts(ind+1, "EnumOptions", e.sub("options"), nil)
	if rr := e.msgs("reserved_range"); len(rr) > 0 {
		r.emit(ind+1, fmt.Sprintf("reserved %s;", r.ranges(rr, false)))
	}
	if rn := e.strs("reserved_name"); len(rn) > 0 {
		r.emit(ind+1, fmt.Sprintf("reserved %s;", r.reservedNames(rn)))
	}
	for _, v := range e.msgs("value") {
		var fo []string
		for _, kv := range pRenderOptions(r.reg, "EnumValueOptions", v.sub("options"), nil) {
			fo = append(fo, kv.k+" = "+kv.v)
		}
		optS := ""
		if len(fo) > 0 {
			optS = " [" + strings.Join(fo, ", ") + "]"
		}
		num, _ := v.i64("number")
		r.emit(ind+1, fmt.Sprintf("%s = %d%s;", v.str("name"), num, optS))
	}
	r.emit(ind, "}")
}

func (r *pFileRenderer) renderExtends(exts []pMsg, ind int, scope string) {
	var order []string
	groups := make(map[string][]pMsg)
	for _, x := range exts {
		ext := x.str("extendee")
		if _, seen := groups[ext]; !seen {
			order = append(order, ext)
		}
		groups[ext] = append(groups[ext], x)
	}
	for _, ext := range order {
		r.emit(ind, fmt.Sprintf("extend %s {", r.reg.short(ext, scope)))
		for _, f := range groups[ext] {
			r.renderField(f, ind+1, scope, nil, nil, false)
		}
		r.emit(ind, "}")
		r.emit(ind, "")
	}
	if len(order) > 0 {
		for len(r.lines) > 0 && r.lines[len(r.lines)-1] == "" {
			r.lines = r.lines[:len(r.lines)-1]
		}
		r.emit(0, "")
	}
}

func (r *pFileRenderer) renderMsg(m pMsg, ind int, scope string) {
	full := pJoin(scope, m.str("name"))
	r.emit(ind, fmt.Sprintf("%smessage %s {", r.visPrefix(m), m.str("name")))
	r.optStmts(ind+1, "MessageOptions", m.sub("options"), map[string]bool{"map_entry": true})
	if rr := m.msgs("reserved_range"); len(rr) > 0 {
		r.emit(ind+1, fmt.Sprintf("reserved %s;", r.ranges(rr, true)))
	}
	if rn := m.strs("reserved_name"); len(rn) > 0 {
		r.emit(ind+1, fmt.Sprintf("reserved %s;", r.reservedNames(rn)))
	}
	for _, er := range m.msgs("extension_range") {
		var eo []string
		for _, kv := range pRenderOptions(r.reg, "ExtensionRangeOptions", er.sub("options"), nil) {
			eo = append(eo, kv.k+" = "+kv.v)
		}
		eoS := ""
		if len(eo) > 0 {
			eoS = " [" + strings.Join(eo, ", ") + "]"
		}
		r.emit(ind+1, fmt.Sprintf("extensions %s%s;", r.ranges([]pMsg{er}, true), eoS))
	}

	nested := make(map[string]pMsg)
	for _, n := range m.msgs("nested_type") {
		nested[n.str("name")] = n
	}
	maps := make(map[string]pMsg)
	groups := make(map[string]pMsg)
	hidden := make(map[string]bool)
	for _, f := range m.msgs("field") {
		tn := strings.TrimPrefix(f.str("type_name"), ".")
		nn := tn
		if dot := strings.LastIndexByte(tn, '.'); dot >= 0 {
			nn = tn[dot+1:]
		}
		ft, _ := f.i64("type")
		lbl, _ := f.i64("label")
		if (ft == 10 || ft == 11) && tn == full+"."+nn {
			if ne, ok := nested[nn]; ok {
				if lbl == 3 && ne.sub("options") != nil && ne.sub("options").boolv("map_entry") {
					maps[f.str("name")] = ne
					hidden[nn] = true
				} else if ft == 10 && r.kind != "editions" {
					groups[f.str("name")] = ne
					hidden[nn] = true
				}
			}
		}
	}

	oneofs := make(map[int64][]pMsg)
	for _, f := range m.msgs("field") {
		if oi, ok := f.i64("oneof_index"); ok && !f.boolv("proto3_optional") {
			oneofs[oi] = append(oneofs[oi], f)
		}
	}
	done := make(map[int64]bool)
	decls := m.msgs("oneof_decl")
	for _, f := range m.msgs("field") {
		oi, hasOI := f.i64("oneof_index")
		if hasOI && !f.boolv("proto3_optional") && oi >= 0 && int(oi) < len(decls) {
			if done[oi] {
				continue
			}
			done[oi] = true
			r.emit(ind+1, fmt.Sprintf("oneof %s {", decls[oi].str("name")))
			r.optStmts(ind+2, "OneofOptions", decls[oi].sub("options"), nil)
			for _, g := range oneofs[oi] {
				r.renderField(g, ind+2, full, maps[g.str("name")], groups[g.str("name")], true)
			}
			r.emit(ind+1, "}")
		} else {
			r.renderField(f, ind+1, full, maps[f.str("name")], groups[f.str("name")], false)
		}
	}
	for _, e := range m.msgs("enum_type") {
		r.emit(ind+1, "")
		r.renderEnum(e, ind+1)
	}
	for _, n := range m.msgs("nested_type") {
		if hidden[n.str("name")] {
			continue
		}
		r.emit(ind+1, "")
		r.renderMsg(n, ind+1, full)
	}
	if ex := m.msgs("extension"); len(ex) > 0 {
		r.emit(ind+1, "")
		r.renderExtends(ex, ind+1, full)
		for len(r.lines) > 0 && r.lines[len(r.lines)-1] == "" {
			r.lines = r.lines[:len(r.lines)-1]
		}
	}
	r.emit(ind, "}")
}

func (r *pFileRenderer) ftype(f pMsg, scope string) string {
	ft, ok := f.i64("type")
	if !ok {
		if f.str("type_name") != "" {
			ft = 11
		} else {
			ft = 9
		}
	}
	if s, ok := pScalarNames[ft]; ok {
		return s
	}
	return r.reg.short(f.str("type_name"), scope)
}

func (r *pFileRenderer) renderField(f pMsg, ind int, scope string, mapEntry, groupMsg pMsg, inOneof bool) {
	ft, ok := f.i64("type")
	if !ok {
		if f.str("type_name") != "" {
			ft = 11
		} else {
			ft = 9
		}
	}
	label, ok := f.i64("label")
	if !ok {
		label = 1
	}
	lbl := ""
	var extra []string
	if !inOneof {
		switch r.kind {
		case "proto2":
			switch label {
			case 1:
				lbl = "optional "
			case 2:
				lbl = "required "
			case 3:
				lbl = "repeated "
			}
		case "proto3":
			if label == 3 {
				lbl = "repeated "
			} else if f.boolv("proto3_optional") {
				lbl = "optional "
			}
		default:
			if label == 3 {
				lbl = "repeated "
			}
			if label == 2 {
				extra = append(extra, "features.field_presence = LEGACY_REQUIRED")
			}
			if ft == 10 {
				extra = append(extra, "features.message_encoding = DELIMITED")
			}
		}
	}
	var tstr string
	if mapEntry != nil {
		kt, vt := "string", "string"
		for _, mf := range mapEntry.msgs("field") {
			mn, _ := mf.i64("number")
			if mn == 1 {
				kt = r.ftype(mf, scope)
			} else if mn == 2 {
				vt = r.ftype(mf, scope)
			}
		}
		tstr = fmt.Sprintf("map<%s, %s>", kt, vt)
		lbl = ""
	} else if ft == 10 && groupMsg != nil {
		tstr = "group"
	} else {
		tstr = r.ftype(f, scope)
	}
	var opts []string
	if dv, ok := f["default_value"].(string); ok {
		if ft == 9 {
			dv = pQStr(dv)
		} else if ft == 12 {
			dv = fmt.Sprintf(`"%s"`, dv)
		}
		opts = append(opts, "default = "+dv)
	}
	if jn, ok := f["json_name"].(string); ok && jn != pJSONNameDefault(f.str("name")) {
		opts = append(opts, "json_name = "+pQStr(jn))
	}
	for _, kv := range pRenderOptions(r.reg, "FieldOptions", f.sub("options"), nil) {
		opts = append(opts, kv.k+" = "+kv.v)
	}
	opts = append(opts, extra...)
	oc := ""
	if len(opts) > 0 {
		oc = " [" + strings.Join(opts, ", ") + "]"
	}
	num, _ := f.i64("number")
	if groupMsg != nil && tstr == "group" {
		r.emit(ind, fmt.Sprintf("%sgroup %s = %d%s {", lbl, groupMsg.str("name"), num, oc))
		sub := newPFileRenderer(r.tree, r.reg, nil)
		sub.kind = r.kind
		sub.pkg = r.pkg
		sub.renderMsg(groupMsg, 0, scope)
		if len(sub.lines) >= 2 {
			for _, ln := range sub.lines[1 : len(sub.lines)-1] {
				r.emit(ind, ln)
			}
		}
		r.emit(ind, "}")
	} else {
		r.emit(ind, fmt.Sprintf("%s%s %s = %d%s;", lbl, tstr, f.str("name"), num, oc))
	}
}

func (r *pFileRenderer) renderService(s pMsg, ind int) {
	full := pJoin(r.pkg, s.str("name"))
	r.emit(ind, fmt.Sprintf("service %s {", s.str("name")))
	r.optStmts(ind+1, "ServiceOptions", s.sub("options"), nil)
	for _, mth := range s.msgs("method") {
		ins := r.reg.short(mth.str("input_type"), full)
		if mth.boolv("client_streaming") {
			ins = "stream " + ins
		}
		outs := r.reg.short(mth.str("output_type"), full)
		if mth.boolv("server_streaming") {
			outs = "stream " + outs
		}
		mo := pRenderOptions(r.reg, "MethodOptions", mth.sub("options"), nil)
		if len(mo) > 0 {
			r.emit(ind+1, fmt.Sprintf("rpc %s(%s) returns (%s) {", mth.str("name"), ins, outs))
			for _, kv := range mo {
				r.emit(ind+2, fmt.Sprintf("option %s = %s;", kv.k, kv.v))
			}
			r.emit(ind+1, "}")
		} else {
			r.emit(ind+1, fmt.Sprintf("rpc %s(%s) returns (%s);", mth.str("name"), ins, outs))
		}
	}
	r.emit(ind, "}")
}

func pBraceBalance(text string) bool {
	depth := 0
	for i := 0; i < len(text); i++ {
		c := text[i]
		if c == '/' && i+1 < len(text) && text[i+1] == '/' {
			nl := strings.IndexByte(text[i:], '\n')
			if nl < 0 {
				break
			}
			i += nl
			continue
		}
		if c == '"' {
			i++
			for i < len(text) && text[i] != '"' {
				if text[i] == '\\' {
					i++
				}
				i++
			}
			continue
		}
		if c == '{' {
			depth++
		} else if c == '}' {
			depth--
			if depth < 0 {
				return false
			}
		}
	}
	return depth == 0
}

func pCountTree(tree pMsg) map[string]int {
	cnt := map[string]int{
		"messages": 0, "fields": 0, "enums": 0, "enum_values": 0,
		"services": 0, "methods": 0, "extensions": 0, "oneofs": 0, "map_fields": 0,
	}
	var walk func(m pMsg)
	walk = func(m pMsg) {
		cnt["messages"]++
		cnt["fields"] += len(m.msgs("field"))
		cnt["oneofs"] += len(m.msgs("oneof_decl"))
		cnt["extensions"] += len(m.msgs("extension"))
		for _, n := range m.msgs("nested_type") {
			if n.sub("options") != nil && n.sub("options").boolv("map_entry") {
				cnt["map_fields"]++
			} else {
				walk(n)
			}
		}
		for _, e := range m.msgs("enum_type") {
			cnt["enums"]++
			cnt["enum_values"] += len(e.msgs("value"))
		}
	}
	for _, m := range tree.msgs("message_type") {
		walk(m)
	}
	for _, e := range tree.msgs("enum_type") {
		cnt["enums"]++
		cnt["enum_values"] += len(e.msgs("value"))
	}
	for _, s := range tree.msgs("service") {
		cnt["services"]++
		cnt["methods"] += len(s.msgs("method"))
	}
	cnt["extensions"] += len(tree.msgs("extension"))
	return cnt
}

func pFamilyOf(name, pkg string) string {
	if strings.Contains(name, "jetski") || (strings.HasPrefix(pkg, "exa.") && strings.Contains(pkg, "cortex")) {
		return "jetski"
	}
	if strings.Contains(name, "cider") || strings.Contains(pkg, "cider") {
		return "cider"
	}
	if pkg == "exa" || strings.HasPrefix(pkg, "exa.") || strings.Contains(name, "/exa/") {
		return "exa"
	}
	if strings.Contains(name, "businessaicode") || strings.Contains(name, "gca/aicode") {
		return "businessaicode"
	}
	if strings.HasPrefix(name, "google/protobuf/") || strings.HasSuffix(name, "descriptor.proto") {
		return "protobuf"
	}
	if strings.HasPrefix(name, "google/") {
		return "google"
	}
	return "other"
}

func prosePreview(raw []byte) string {
	out := make([]byte, len(raw))
	for i, c := range raw {
		if c >= 32 && c < 127 {
			out[i] = c
		} else {
			out[i] = '.'
		}
	}
	return string(out)
}

func runRecoverProtos(binaryPath, cliRoot string, verbose bool) error {
	img, err := OpenMachO(binaryPath)
	if err != nil {
		return err
	}
	data := img.Data
	outDir := filepath.Join(cliRoot, "reconstructed", "proto")
	indexPath := filepath.Join(cliRoot, "metadata", "recovered-protos.json")

	// Read version from bin/agy-info.json if present
	agyVer := "unknown"
	if ib, err := os.ReadFile(filepath.Join(cliRoot, "bin", "agy-info.json")); err == nil {
		var ai struct{ Version string `json:"version"` }
		if json.Unmarshal(ib, &ai) == nil && ai.Version != "" {
			agyVer = ai.Version
		}
	}

	// 1. Discover rawDesc candidates
	cands := pFindCandidates(data)
	var rawFound []*pScanRes
	rejected := make([]map[string]any, 0)
	coveredUntil := -1
	for _, off := range cands {
		if off < coveredUntil {
			continue
		}
		res := pScanFile(data, off, minInt(len(data), off+16*1024*1024))
		if res == nil || !pAcceptScan(res) {
			reason := "no name"
			if res != nil {
				reason = res.reason
			}
			nm := "?"
			if off+2 < len(data) && data[off+1] < 128 && off+2+int(data[off+1]) <= len(data) {
				nm = string(data[off+2 : off+2+int(data[off+1])])
			}
			rejected = append(rejected, map[string]any{"offset": off, "reason": reason, "name": nm})
			continue
		}
		rawFound = append(rawFound, res)
		coveredUntil = res.end
	}

	// 2. Discover gzip-compressed FileDescriptorProtos
	type gzRes struct {
		res     *pScanRes
		gzOff   int
		gzLen   int
		raw     []byte
		full    bool
	}
	var gzFound []gzRes
	sig := []byte{0x1f, 0x8b, 0x08}
	// Scan rodata/data segments
	type sr struct{ lo, hi int }
	var scanRanges []sr
	for _, s := range img.Layout.Segments {
		if s.SegName == "__TEXT" {
			if ro, ok := img.Sections["__TEXT.__rodata"]; ok {
				scanRanges = append(scanRanges, sr{int(ro.FileOff), int(ro.FileOff) + int(ro.Size)})
			}
		} else if s.SegName == "__DATA_CONST" || s.SegName == "__DATA" {
			scanRanges = append(scanRanges, sr{int(s.FileOff), int(s.FileOff + s.FileSize)})
		}
	}
	for _, rg := range scanRanges {
		pos := rg.lo
		if rg.hi > len(data) {
			rg.hi = len(data)
		}
		for pos < rg.hi {
			idx := bytes.Index(data[pos:rg.hi], sig)
			if idx < 0 {
				break
			}
			goff := pos + idx
			pos = goff + 3
			if goff+10 >= len(data) || data[goff+3]&0xe0 != 0 {
				continue
			}
			raw, compLen, ok := decompressGzipStream(data[goff:minInt(len(data), goff+4_000_000)], 4_000_000)
			if !ok || len(raw) < 4 || raw[0] != 0x0a {
				continue
			}
			res := pScanFile(raw, 0, len(raw))
			if res == nil || !pAcceptScan(res) {
				continue
			}
			gzFound = append(gzFound, gzRes{res: res, gzOff: goff, gzLen: compLen, raw: raw, full: res.end == len(raw)})
		}
	}

	// 3. ARM64 machine-code cross-check via gopclntab
	pcl, err := ParsePclntab(img)
	if err != nil {
		return err
	}
	rawStarts := make(map[int]bool, len(rawFound))
	for _, r := range rawFound {
		rawStarts[r.start] = true
	}
	type asmRec struct {
		Function         string   `json:"function"`
		FunctionVA       string   `json:"function_va"`
		RodataVA         string   `json:"rodata_va"`
		LengthCandidates []uint64 `json:"length_candidates"`
	}
	asmByStart := make(map[int][]asmRec)
	unmatchedInits := make([]string, 0)
	protoFnCount := 0
	for i := 0; i < int(pcl.Header.NFunc); i++ {
		nm := pcl.Name(i)
		if !reProtoFn.MatchString(nm) {
			continue
		}
		protoFnCount++
		va := pcl.EntryVA[i]
		sz := pcl.Size(i)
		off, ok := img.VAToOff(va)
		if !ok || sz == 0 || off+sz > uint64(len(data)) {
			continue
		}
		ev := arm64Scan(data[off:off+sz], va)
		matched := false
		for _, e := range ev {
			if e.kind != "ptr" {
				continue
			}
			poff, ok := img.VAToOff(e.val)
			if !ok || !rawStarts[int(poff)] {
				continue
			}
			lenSet := make(map[uint64]bool)
			for _, c := range ev {
				if c.kind == "const" {
					diff := c.idx - e.idx
					if diff < 0 {
						diff = -diff
					}
					if diff <= 10 && c.val >= 16 && c.val <= 8_000_000 {
						lenSet[c.val] = true
					}
				}
			}
			lens := make([]uint64, 0, len(lenSet))
			for lv := range lenSet {
				lens = append(lens, lv)
			}
			sort.Slice(lens, func(a, b int) bool { return lens[a] < lens[b] })
			asmByStart[int(poff)] = append(asmByStart[int(poff)], asmRec{
				Function: nm, FunctionVA: fmt.Sprintf("0x%x", va),
				RodataVA: fmt.Sprintf("0x%x", e.val), LengthCandidates: lens,
			})
			matched = true
		}
		if !matched && strings.HasSuffix(nm, "_proto_init") {
			unmatchedInits = append(unmatchedInits, nm)
		}
	}

	if verbose {
		fmt.Fprintf(os.Stderr, "raw %d gzip %d asm-matched %d\n", len(rawFound), len(gzFound), len(asmByStart))
	}

	type protoEntry struct {
		tree         pMsg
		blob         []byte
		asmConfirmed bool
		sources      []map[string]any
		boundary     string
		reason       string
		trailing     []byte
		asm          []asmRec
		override     map[string]any
		alternates   []map[string]any
	}
	entries := make(map[string]*protoEntry)
	put := func(name string, ent *protoEntry) {
		cur, exists := entries[name]
		if !exists {
			entries[name] = ent
			return
		}
		if bytes.Equal(cur.blob, ent.blob) {
			cur.sources = append(cur.sources, ent.sources...)
			if len(ent.asm) > 0 && len(cur.asm) == 0 {
				cur.asm = ent.asm
			}
			if ent.asmConfirmed {
				cur.asmConfirmed = true
			}
			return
		}
		better, worse := cur, ent
		curScore := 0
		if cur.asmConfirmed {
			curScore = 1
		}
		entScore := 0
		if ent.asmConfirmed {
			entScore = 1
		}
		if entScore > curScore || (entScore == curScore && len(ent.blob) > len(cur.blob)) {
			better, worse = ent, cur
		}
		better.alternates = append(better.alternates, map[string]any{
			"sources": worse.sources, "length": len(worse.blob), "sha256": sha256Hex(worse.blob),
		})
		entries[name] = better
	}

	for _, r := range rawFound {
		start, end := r.start, r.end
		asm := asmByStart[start]
		length := uint64(end - start)
		confirmed := false
		for _, a := range asm {
			for _, lv := range a.LengthCandidates {
				if lv == length {
					confirmed = true
					break
				}
			}
		}
		boundary := r.boundary
		var override map[string]any
		if len(asm) > 0 && !confirmed {
			lenSet := make(map[uint64]bool)
			for _, a := range asm {
				for _, lv := range a.LengthCandidates {
					lenSet[lv] = true
				}
			}
			var lens []uint64
			for lv := range lenSet {
				lens = append(lens, lv)
			}
			sort.Slice(lens, func(a, b int) bool { return lens[a] < lens[b] })
			for _, c := range lens {
				res := pScanFile(data, start, start+int(c))
				if res != nil && res.end == start+int(c) && pAcceptScan(res) {
					r = res
					end = start + int(c)
					length = c
					confirmed = true
					boundary = "asm_length_override"
					override = map[string]any{"validator_length": length, "asm_length": c}
					break
				}
			}
		}
		va, _ := img.OffToVA(uint64(start))
		trEnd := minInt(len(data), end+40)
		put(r.tree.str("name"), &protoEntry{
			tree: r.tree, blob: data[start:end], asmConfirmed: confirmed,
			sources: []map[string]any{{
				"kind": "rawDesc", "file_offset": start, "va": fmt.Sprintf("0x%x", va),
				"section": img.SectionOfOff(uint64(start)), "length": end - start,
			}},
			boundary: boundary, reason: r.reason, trailing: data[end:trEnd], asm: asm, override: override,
			alternates: make([]map[string]any, 0),
		})
	}
	for _, g := range gzFound {
		va, _ := img.OffToVA(uint64(g.gzOff))
		blob := g.raw[:g.res.end]
		trEnd := minInt(len(g.raw), g.res.end+40)
		reason := g.res.reason
		if g.full {
			reason = "gzip stream end"
		}
		put(g.res.tree.str("name"), &protoEntry{
			tree: g.res.tree, blob: blob, asmConfirmed: false,
			sources: []map[string]any{{
				"kind": "gzip", "file_offset": g.gzOff, "va": fmt.Sprintf("0x%x", va),
				"section": img.SectionOfOff(uint64(g.gzOff)), "compressed_length": g.gzLen,
				"length": len(blob), "fully_consumed": g.full,
			}},
			boundary: g.res.boundary, reason: reason, trailing: g.raw[g.res.end:trEnd], asm: make([]asmRec, 0),
			alternates: make([]map[string]any, 0),
		})
	}

	reg := newPRegistry()
	names := make([]string, 0, len(entries))
	for nm, e := range entries {
		reg.addFile(e.tree)
		names = append(names, nm)
	}
	sort.Strings(names)

	_ = os.RemoveAll(outDir)
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return err
	}

	indexProtos := make([]map[string]any, 0, len(names))
	services := make([]map[string]any, 0)
	packages := make(map[string][]string)
	famCounts := make(map[string]int)
	totals := map[string]int{
		"messages": 0, "fields": 0, "enums": 0, "enum_values": 0,
		"services": 0, "methods": 0, "extensions": 0, "oneofs": 0, "map_fields": 0,
	}
	problems := make([]map[string]any, 0)
	boundaryKinds := make(map[string]int)
	gzNames := make([]string, 0)
	bothNames := make([]string, 0)
	fromRaw := 0
	asmOK := 0
	bracesOK := 0
	exactOK := 0
	unconfirmed := make([]string, 0)

	for _, name := range names {
		e := entries[name]
		rel := name
		if filepath.IsAbs(rel) || strings.Contains(rel, "..") {
			rel = "_unsafe/" + strings.ReplaceAll(strings.ReplaceAll(name, "/", "_"), "..", "_")
		}
		pkg := e.tree.str("package")
		src0 := e.sources[0]
		chkStr := ""
		if e.asmConfirmed {
			chkStr = "; machine-code length cross-check OK"
		}
		header := []string{
			fmt.Sprintf("Recovered from agy v%s (%s) by cli/tools/agy-analyzer", agyVer, binaryPath),
			fmt.Sprintf("source: %s @ file offset 0x%x (va %s, %s), descriptor length %d B, sha256 %s",
				src0["kind"], src0["file_offset"], src0["va"], src0["section"], len(e.blob), sha256Hex(e.blob)[:16]),
			fmt.Sprintf("boundary: %s%s", e.boundary, chkStr),
		}
		text := newPFileRenderer(e.tree, reg, header).render()
		balanced := pBraceBalance(text)
		target := filepath.Join(outDir, rel)
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(target, []byte(text), 0o644); err != nil {
			return err
		}
		cnt := pCountTree(e.tree)
		for k, v := range cnt {
			totals[k] += v
		}
		fam := pFamilyOf(name, pkg)
		famCounts[fam]++
		packages[pkg] = append(packages[pkg], name)
		deps := e.tree.strs("dependency")
		pub := make(map[int64]bool)
		for _, v := range e.tree.i64s("public_dependency") {
			pub[v] = true
		}
		weak := make(map[int64]bool)
		for _, v := range e.tree.i64s("weak_dependency") {
			weak[v] = true
		}
		imports := make([]map[string]any, len(deps))
		for i, d := range deps {
			imports[i] = map[string]any{"path": d, "public": pub[int64(i)], "weak": weak[int64(i)]}
		}
		for _, s := range e.tree.msgs("service") {
			full := pJoin(pkg, s.str("name"))
			methods := make([]map[string]any, 0, len(s.msgs("method")))
			for _, m := range s.msgs("method") {
				methods = append(methods, map[string]any{
					"name":             m.str("name"),
					"input":            strings.TrimPrefix(m.str("input_type"), "."),
					"output":           strings.TrimPrefix(m.str("output_type"), "."),
					"client_streaming": m.boolv("client_streaming"),
					"server_streaming": m.boolv("server_streaming"),
				})
			}
			services = append(services, map[string]any{
				"proto": name, "service": s.str("name"), "full_name": full, "methods": methods,
			})
		}
		chk := pScanFile(e.blob, 0, len(e.blob))
		exact := chk != nil && chk.end == len(e.blob)
		var edStr any
		if ed, ok := e.tree.i64("edition"); ok {
			if s, ok2 := protoEnums["Edition"][ed]; ok2 {
				edStr = s
			}
		}
		var goPkg any
		if opts := e.tree.sub("options"); opts != nil && opts.str("go_package") != "" {
			goPkg = opts.str("go_package")
		}
		syn := e.tree.str("syntax")
		if syn == "" {
			syn = "proto2"
		}
		hasRaw, hasGz := false, false
		for _, s := range e.sources {
			if s["kind"] == "rawDesc" {
				hasRaw = true
			}
			if s["kind"] == "gzip" {
				hasGz = true
			}
		}
		if hasRaw {
			fromRaw++
		}
		if hasGz {
			gzNames = append(gzNames, name)
		}
		if hasRaw && hasGz {
			bothNames = append(bothNames, name)
		}
		if e.asmConfirmed {
			asmOK++
		} else {
			unconfirmed = append(unconfirmed, name)
		}
		if balanced {
			bracesOK++
		}
		if exact {
			exactOK++
		}
		if !balanced || !exact {
			problems = append(problems, map[string]any{"proto": name, "braces_balanced": balanced, "exact_reparse": exact})
		}
		boundaryKinds[e.boundary]++
		optImports := e.tree.strs("option_dependency")
		if optImports == nil {
			optImports = []string{}
		}
		indexProtos = append(indexProtos, map[string]any{
			"proto_path": name, "package": pkg, "family": fam,
			"syntax": syn, "edition": edStr, "go_package": goPkg,
			"imports": imports, "option_imports": optImports, "counts": cnt,
			"descriptor_length": len(e.blob), "descriptor_sha256": sha256Hex(e.blob),
			"sources": e.sources, "boundary": e.boundary, "boundary_reason": e.reason,
			"boundary_exact_reparse": exact, "asm_confirmed": e.asmConfirmed,
			"asm_functions": e.asm, "asm_override": e.override,
			"trailing_after_end_ascii": prosePreview(e.trailing),
			"output":                   filepath.Join("reconstructed/proto", rel),
			"output_bytes":             len(text), "braces_balanced": balanced,
			"alternates":               e.alternates,
		})
	}
	bothSet := make(map[string]bool)
	for _, n := range bothNames {
		bothSet[n] = true
	}
	gzOnly := make([]string, 0)
	for _, n := range gzNames {
		if !bothSet[n] {
			gzOnly = append(gzOnly, n)
		}
	}
	rpcMethods := 0
	for _, s := range services {
		rpcMethods += len(s["methods"].([]map[string]any))
	}
	famCore := famCounts["jetski"] + famCounts["exa"] + famCounts["cider"] + famCounts["businessaicode"]
	summary := map[string]any{
		"total_protos":                      len(indexProtos),
		"from_rawdesc":                      fromRaw,
		"from_gzip":                         len(gzNames),
		"in_both_rawdesc_and_gzip":          len(bothNames),
		"gzip_only":                         gzOnly,
		"candidates_scanned":                len(cands),
		"candidates_rejected":               len(rejected),
		"asm_functions_scanned":             protoFnCount,
		"asm_confirmed_exact_length":        asmOK,
		"asm_unconfirmed":                   len(unconfirmed),
		"proto_init_without_matching_rawdesc": len(unmatchedInits),
		"boundary_kinds":                    boundaryKinds,
		"families":                          famCounts,
		"jetski_exa_cider_businessaicode":   famCore,
		"braces_balanced":                   bracesOK,
		"exact_reparse_ok":                  exactOK,
		"totals":                            totals,
		"services":                          len(services),
		"rpc_methods":                       rpcMethods,
		"problems":                          problems,
	}
	for k := range packages {
		sort.Strings(packages[k])
	}
	index := map[string]any{
		"tool":                                "cli/tools/agy-analyzer recover-protos",
		"binary":                              map[string]any{"path": binaryPath, "size": len(data), "sha256": sha256Hex(data)},
		"summary":                             summary,
		"unconfirmed_by_machine_code":         unconfirmed,
		"rejected_candidates":                 rejected,
		"proto_init_without_matching_rawdesc": unmatchedInits,
		"packages":                            packages,
		"services":                            services,
		"protos":                              indexProtos,
	}
	if err := writeJSONFile(indexPath, index); err != nil {
		return err
	}
	outSum := make(map[string]any)
	for k, v := range summary {
		if k != "gzip_only" {
			outSum[k] = v
		}
	}
	sb, _ := json.MarshalIndent(outSum, "", "  ")
	fmt.Println(string(sb))
	return nil
}

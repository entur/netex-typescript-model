GEN      := generated-src
CONFIG   := assembly-config.json
ASSEMBLY ?= base
VERSION  ?= 0.0.0-dev
comma    := ,

# Optional: --sub-graph <TypeName> prunes output to reachable definitions.
# Optional: COLLAPSE=1 collapses transparent wrappers (only with SUB_GRAPH).
# Usage: make schema ASSEMBLY=network SUB_GRAPH=StopPlace COLLAPSE=1
SUB_GRAPH ?=
COLLAPSE  ?=

# Parse NeTEx version and branch from assembly-config.json (no jq dependency)
NETEX_VERSION := $(shell grep '"version"' $(CONFIG) | head -1 | sed 's/.*: *"\([^"]*\)".*/\1/')
NETEX_BRANCH  := $(shell grep '"branch"' $(CONFIG) | head -1 | sed 's/.*: *"\([^"]*\)".*/\1/')
TARBALL_PREFIX = netex-$(NETEX_VERSION)-$(NETEX_BRANCH)-$(OUT_NAME)
TARBALL_NAME   = $(TARBALL_PREFIX)-v$(VERSION).tgz

# Normalize ASSEMBLY: sort '+'-separated parts alphabetically so
# timetable+network → network+timetable (matches resolveAssembly() output).
# 'override' is needed because command-line vars outrank file assignments.
ifneq ($(ASSEMBLY),base)
  override ASSEMBLY := $(shell echo '$(ASSEMBLY)' | tr '+' '\n' | sort | tr '\n' '+' | sed 's/+$$//')
  PARTS_FLAG := --parts $(subst +,$(comma),$(ASSEMBLY))
endif

# Output name: assembly@Root when SUB_GRAPH is set, @tiny suffix when COLLAPSE.
ifdef SUB_GRAPH
  SG_FLAG      := --sub-graph $(SUB_GRAPH)
  ifdef COLLAPSE
    OUT_NAME   := $(ASSEMBLY)@$(SUB_GRAPH)@tiny
    CL_FLAG    := --collapse
  else
    OUT_NAME   := $(ASSEMBLY)@$(SUB_GRAPH)
  endif
else
  OUT_NAME     := $(ASSEMBLY)
endif

.PHONY: all schema tarball tarball-generator clean clean_xsd cli-bundle hooks test-converter

all: $(GEN)/$(OUT_NAME)/netex-schema.html

# Enable the tracked git hooks (security pre-commit). Run once per clone.
hooks:
	git config core.hooksPath .githooks
	@echo "git hooks enabled (core.hooksPath=.githooks)"

schema: $(GEN)/$(OUT_NAME)/netex-schema.html

# ── Schema HTML viewer ────────────────────────────────────────────────────────

SCHEMA_HTML_SRCS := html-ts-gen/scripts/build-schema-html.ts \
	$(wildcard html-ts-gen/scripts/lib/*.ts) \
	html-ts-gen/scripts/static/schema-viewer-host-app.js \
	html-ts-gen/scripts/static/schema-viewer.css

$(GEN)/$(OUT_NAME)/netex-schema.html: $(GEN)/$(OUT_NAME)/$(OUT_NAME).schema.json $(SCHEMA_HTML_SRCS)
	npx --prefix html-ts-gen tsx html-ts-gen/scripts/build-schema-html.ts

# ── CLI bundle ────────────────────────────────────────────────────────────────

CLI_BUNDLE_SRCS := html-ts-gen/scripts/ts-gen.ts \
	$(wildcard html-ts-gen/scripts/lib/*.ts) \
	html-ts-gen/scripts/build-cli-bundle.ts

html-ts-gen/dist/ts-gen.mjs: $(CLI_BUNDLE_SRCS)
	npx --prefix html-ts-gen tsx html-ts-gen/scripts/build-cli-bundle.ts --out html-ts-gen/dist/ts-gen.mjs

cli-bundle: html-ts-gen/dist/ts-gen.mjs

# ── JSON Schema from XSD ──────────────────────────────────────────────────────

$(GEN)/$(OUT_NAME)/$(OUT_NAME).schema.json: xsd/2.0/NeTEx_publication.xsd json-schema/xsd-to-jsonschema.js
	cd json-schema \
	  && mvn generate-resources -q \
	  && java -Dscript.args="../xsd/2.0 ../$(GEN)/$(OUT_NAME) ../$(CONFIG)$(if $(PARTS_FLAG), $(PARTS_FLAG))$(if $(SG_FLAG), $(SG_FLAG))$(if $(CL_FLAG), $(CL_FLAG))" \
	       -cp "$$(cat target/classpath.txt)" com.oracle.truffle.js.shell.JSLauncher \
	       --experimental-options --js.ecmascript-version=2022 --engine.WarnInterpreterOnly=false \
	       xsd-to-jsonschema.js \
	  && cd ../html-ts-gen && npm run validate:jsonschema

# ── Converter tests (#57) ─────────────────────────────────────────────────────
# Fixture XSDs, real-NeTEx asserts, corpus counts and --collapse checks
# (html-ts-gen/scripts/lib/__tests__/converter-*.test.ts). Real-NeTEx suites read
# generated-src/base, rebuilt here whenever the converter changes.

test-converter:
	$(MAKE) ASSEMBLY=base SUB_GRAPH= COLLAPSE= $(GEN)/base/base.schema.json
	cd html-ts-gen && npx vitest run scripts/lib/__tests__/converter-

# ── XSD download ──────────────────────────────────────────────────────────────

xsd/2.0/NeTEx_publication.xsd:
	cd json-schema && mvn initialize -q

# ── Release tarballs ───────────────────────────────────────────────────────────
# Two artifact tracks:
#   tarball-generator → schema-less codegen CLI as an npm package (assembly-agnostic).
#   tarball           → legacy bundled tarball (schema + viewer + CLI all in one).

# Generator-only tarball: ships the bundled CLI without any schema. Consumers
# pair it with a separately-downloaded netex-jsonschema-full-*.json file via
# the CLI's --schema flag.
GEN_TARBALL_NAME  = netex-ts-gen-v$(VERSION).tgz
GEN_TARBALL_STAGE = $(GEN)/netex-ts-gen-v$(VERSION)

tarball-generator: $(GEN)/$(GEN_TARBALL_NAME)

$(GEN)/$(GEN_TARBALL_NAME): html-ts-gen/dist/ts-gen.mjs
	rm -rf $(GEN_TARBALL_STAGE)
	mkdir -p $(GEN_TARBALL_STAGE)/package
	cp html-ts-gen/dist/ts-gen.mjs $(GEN_TARBALL_STAGE)/package/
	chmod +x $(GEN_TARBALL_STAGE)/package/ts-gen.mjs
	npx --prefix html-ts-gen tsx html-ts-gen/scripts/build-generator-pkg.ts \
	    --version "$(VERSION)" --out-dir "$(GEN_TARBALL_STAGE)/package"
	tar -czf $@ -C $(GEN_TARBALL_STAGE) package
	rm -rf $(GEN_TARBALL_STAGE)

# Legacy bundled tarball (schema + viewer + CLI). Retained for backwards-compat
# during the transition; prefer tarball-generator + the standalone schema file.
tarball: $(GEN)/$(TARBALL_NAME)

# Top-level dir inside the .tgz must be 'package' for npm install support.
TARBALL_STAGE = $(GEN)/$(TARBALL_PREFIX)

$(GEN)/$(TARBALL_NAME): $(GEN)/$(OUT_NAME)/$(OUT_NAME).schema.json \
                       $(GEN)/$(OUT_NAME)/netex-schema.html \
                       html-ts-gen/dist/ts-gen.mjs
	rm -rf $(TARBALL_STAGE)
	mkdir -p $(TARBALL_STAGE)/package
	cp $(GEN)/$(OUT_NAME)/$(OUT_NAME).schema.json $(TARBALL_STAGE)/package/
	cp $(GEN)/$(OUT_NAME)/netex-schema.html $(TARBALL_STAGE)/package/
	cp html-ts-gen/dist/ts-gen.mjs $(TARBALL_STAGE)/package/
	chmod +x $(TARBALL_STAGE)/package/ts-gen.mjs
	npx --prefix html-ts-gen tsx html-ts-gen/scripts/build-tarball-pkg-json.ts \
	    --assembly "$(OUT_NAME)" --version "$(VERSION)" --out-dir "$(TARBALL_STAGE)/package" \
	    --tarball-name "$(TARBALL_NAME)"
	tar -czf $@ -C $(TARBALL_STAGE) package
	rm -rf $(TARBALL_STAGE)

clean:
	rm -rf $(GEN) json-schema/target
clean_xsd:
	rm -rf xsd

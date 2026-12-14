/*global Module*/
// WebMIDI output map (read by backends/midi/webmidi.cpp). No permission prompt: stays empty.
var midiOutputMap = new Map();

// Arguments are provided by the launcher page (Module.arguments); fallback to the URL hash.
if (!Array.isArray(Module["arguments"]) || Module["arguments"].length === 0) {
  Module["arguments"] = [];
  if (window.location.hash.length > 1) {
    decodeURI(window.location.hash.substring(1)).split(" ").forEach(function (p) {
      if (p) Module["arguments"].push(p);
    });
  }
}

// Response.bytes() is used by the HTTP filesystem but missing on older (TV) browsers.
if (typeof Response !== "undefined" && !Response.prototype.bytes) {
  Response.prototype.bytes = async function () {
    return new Uint8Array(await this.arrayBuffer());
  };
}

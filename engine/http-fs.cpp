/* ScummVM - Graphic Adventure Engine
 *
 * ScummVM is the legal property of its developers, whose names
 * are too numerous to list here. Please refer to the COPYRIGHT
 * file distributed with this source distribution.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 */
// Disable symbol overrides so that we can use system headers.
#define FORBIDDEN_SYMBOL_EXCEPTION_FILE
#define FORBIDDEN_SYMBOL_EXCEPTION_getenv

#ifdef EMSCRIPTEN

#include "backends/fs/emscripten/http-fs.h"
#include "backends/cloud/downloadrequest.h"
#include "backends/fs/fs-factory.h"
#include "backends/fs/posix/posix-fs.h"
#include "backends/fs/posix/posix-iostream.h"
#include "common/debug.h"
#include "common/formats/json.h"
#include "common/memstream.h"
#include "common/stream.h"
#include "common/util.h"
#include <string.h>
#include <emscripten.h>

HTTPFilesystemNode::HTTPFilesystemNode(const Common::String &path, const Common::String &displayName, const Common::String &baseUrl, bool isValid, bool isDirectory, int size) : _path(path), _displayName(displayName), _url(baseUrl), _isValid(isValid), _isDirectory(isDirectory), _size(size) {
	debug(5, "HTTPFilesystemNode::HTTPFilesystemNode(%s, %s)", path.c_str(), baseUrl.c_str());
	assert(path.size() > 0);
	assert(isDirectory || size >= 0 || !isValid);
	_children = new AbstractFSList();
}

HTTPFilesystemNode::HTTPFilesystemNode(const Common::String &p) : _path(p), _isValid(false), _isDirectory(false), _size(-1) {
	debug(5, "HTTPFilesystemNode::HTTPFilesystemNode(%s)", p.c_str());
	assert(p.size() > 0);
	_children = new AbstractFSList();

	// Normalize the path (that is, remove unneeded slashes etc.)
	_path = Common::normalizePath(_path, '/');
	_displayName = Common::lastPathComponent(_path, '/');
	if (_path == DATA_PATH) { // need special case for handling the root of the http-filesystem
		_isDirectory = true;
		_isValid = true;
		_url = _path;
	} else { // we need to peek in the parent folder to see if the node exists and if it's a directory
		AbstractFSNode *parent = getParent();
		AbstractFSList tmp = AbstractFSList();
		parent->getChildren(tmp, Common::FSNode::kListAll, true);
		for (AbstractFSList::iterator i = tmp.begin(); i != tmp.end(); ++i) {
			AbstractFSNode *child = *i;
			if (child->getPath() == _path) {
				_isDirectory = child->isDirectory();
				_isValid = true;
				_url = ((HTTPFilesystemNode *)child)->_url;
				_size = ((HTTPFilesystemNode *)child)->_size;
				break;
			}
		}
	}
	assert(_isDirectory || _size >= 0 || !_isValid);
	debug(5, "HTTPFilesystemNode::HTTPFilesystemNode(%s) -  %s isValid %s isDirectory %s", p.c_str(), _url.c_str(), _isValid ? "True" : "false", _isDirectory ? "True" : "false");
}

AbstractFSNode *HTTPFilesystemNode::getChild(const Common::String &n) const {
	assert(!_path.empty());
	assert(_isDirectory);

	// Make sure the string contains no slashes
	assert(!n.contains('/'));

	// We assume here that _path is already normalized (hence don't bother to call
	//  Common::normalizePath on the final path).
	Common::String newPath(_path);
	if (_path.lastChar() != '/')
		newPath += '/';
	newPath += n;

	return makeNode(newPath);
}

EM_ASYNC_JS(char *, _httpFsFetchIndex, (const char *url), {
	globalThis['httpFsIndexCache'] = globalThis['httpFsIndexCache'] || {};
	returnString = "";
	url = UTF8ToString(url);
	console.debug("Downloading %s", url);
	if (globalThis['httpFsIndexCache'][url]) {
		console.debug("Cache hit for %s", url);
		returnString = globalThis['httpFsIndexCache'][url];
	} else {
		try {
			const response = await fetch(url);
			if (response.ok) {
				returnString = await response.text();
				globalThis['httpFsIndexCache'][url] = returnString;
			}
		} catch (error) {
			console.error(error);
		}
	}
	var size = lengthBytesUTF8(returnString) + 1;
	var ret = Module._malloc(size);
	stringToUTF8Array(returnString, HEAP8, ret, size);
	return ret;
});

EM_ASYNC_JS(bool, _httpFsFetchFile, (const char *url, byte *dataPtr, int dataSize), {
	url = UTF8ToString(url);
	console.debug("Downloading %s", url);
	const notify = (phase, bytes, ok) => {
		if (typeof Module["onHttpActivity"] === "function") {
			try { Module["onHttpActivity"]({ phase, url, offset: 0, length: dataSize, bytes, ok }); } catch {}
		}
	};
	notify("start", 0, true);
	try {
		const response = await fetch(url);
		if (response.ok) {
			const returnBytes = new Uint8Array(await response.arrayBuffer());
			if (returnBytes.length == dataSize) {
				HEAPU8.set(returnBytes, dataPtr);
				notify("end", returnBytes.length, true);
				return true;
			}
		} else {
			console.error("HTTPFilesystemNode::_httpFsFetchFile: %s", response.statusText);
		}
	} catch (error) {
		console.error(error);
	}
	notify("end", 0, false);
	return false;
});

EM_ASYNC_JS(bool, _httpFsFetchRange, (const char *url, double offset, int length, byte *dataPtr), {
	const u = UTF8ToString(url);
	const start = offset;
	const end = offset + length - 1;
	const notify = (phase, bytes, ok) => {
		if (typeof Module["onHttpActivity"] === "function") {
			try { Module["onHttpActivity"]({ phase, url: u, offset: start, length, bytes, ok }); } catch {}
		}
	};
	notify("start", 0, true);
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const response = await fetch(u, {
				headers: { "Range": "bytes=" + start + "-" + end }
			});
			if (response.status === 206) {
				const buf = new Uint8Array(await response.arrayBuffer());
				if (buf.length === length) {
					HEAPU8.set(buf, dataPtr);
					notify("end", buf.length, true);
					return true;
				}
				console.error("HTTPFilesystemNode::_httpFsFetchRange: length mismatch", buf.length, length, u);
				notify("end", 0, false);
				return false;
			} else if (response.status === 200) {
				const full = new Uint8Array(await response.arrayBuffer());
				if (full.length >= start + length) {
					HEAPU8.set(full.subarray(start, start + length), dataPtr);
					notify("end", length, true);
					return true;
				}
				console.error("HTTPFilesystemNode::_httpFsFetchRange: 200 body too short", full.length, start + length, u);
				notify("end", 0, false);
				return false;
			} else if (response.status >= 500 && attempt < 2) {
				await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
				continue;
			} else {
				console.error("HTTPFilesystemNode::_httpFsFetchRange:", response.status, response.statusText, u);
				notify("end", 0, false);
				return false;
			}
		} catch (error) {
			if (attempt < 2) {
				await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
				continue;
			}
			console.error(error);
			notify("end", 0, false);
			return false;
		}
	}
	notify("end", 0, false);
	return false;
});

namespace {

static const uint32 kHttpChunkSize = 512 * 1024;
static const uint32 kHttpMaxChunks = 64; // 32 MiB max global chunk cache
static const int64 kHttpSmallFileLimit = 1024 * 1024; // 1 MiB

struct HttpChunkSlot {
	Common::String url;
	uint32 chunkIdx;
	uint32 len;
	uint64 lastUsed;
	byte *data;
	HttpChunkSlot() : chunkIdx(0), len(0), lastUsed(0), data(nullptr) {}
};

static HttpChunkSlot g_chunkCache[kHttpMaxChunks];
static uint64 g_chunkTick = 0;

const HttpChunkSlot *getHttpChunk(const Common::String &url, int64 fileSize, uint32 chunkIdx) {
	for (uint32 i = 0; i < kHttpMaxChunks; ++i) {
		if (g_chunkCache[i].data && g_chunkCache[i].chunkIdx == chunkIdx && g_chunkCache[i].url == url) {
			g_chunkCache[i].lastUsed = ++g_chunkTick;
			return &g_chunkCache[i];
		}
	}

	uint32 victim = 0;
	uint64 oldest = g_chunkCache[0].lastUsed;
	for (uint32 i = 0; i < kHttpMaxChunks; ++i) {
		if (!g_chunkCache[i].data) {
			victim = i;
			break;
		}
		if (g_chunkCache[i].lastUsed < oldest) {
			oldest = g_chunkCache[i].lastUsed;
			victim = i;
		}
	}

	int64 offset = (int64)chunkIdx * (int64)kHttpChunkSize;
	if (offset >= fileSize)
		return nullptr;
	uint32 len = (uint32)MIN<int64>((int64)kHttpChunkSize, fileSize - offset);
	byte *buf = new byte[len];
	if (!_httpFsFetchRange(url.c_str(), (double)offset, (int)len, buf)) {
		delete[] buf;
		return nullptr;
	}

	delete[] g_chunkCache[victim].data;
	g_chunkCache[victim].url = url;
	g_chunkCache[victim].chunkIdx = chunkIdx;
	g_chunkCache[victim].len = len;
	g_chunkCache[victim].lastUsed = ++g_chunkTick;
	g_chunkCache[victim].data = buf;
	return &g_chunkCache[victim];
}

class HTTPSeekableReadStream final : public Common::SeekableReadStream {
	Common::String _url;
	int64 _size;
	int64 _pos;
	bool _eos;
	bool _err;

public:
	HTTPSeekableReadStream(const Common::String &url, int64 size)
		: _url(url), _size(size), _pos(0), _eos(false), _err(false) {}

	bool err() const override { return _err; }
	void clearErr() override { _err = false; _eos = false; }
	bool eos() const override { return _eos; }
	int64 pos() const override { return _pos; }
	int64 size() const override { return _size; }

	bool seek(int64 offset, int whence = SEEK_SET) override {
		int64 newPos = _pos;
		switch (whence) {
		case SEEK_SET:
			newPos = offset;
			break;
		case SEEK_CUR:
			newPos = _pos + offset;
			break;
		case SEEK_END:
			newPos = _size + offset;
			break;
		default:
			_err = true;
			return false;
		}
		if (newPos < 0 || newPos > _size) {
			_err = true;
			return false;
		}
		_pos = newPos;
		_eos = false;
		return true;
	}

	uint32 read(void *dataPtr, uint32 dataSize) override {
		if (dataSize == 0)
			return 0;
		if (_pos >= _size) {
			_eos = true;
			return 0;
		}

		uint32 toRead = dataSize;
		bool hitEof = false;
		if (_pos + (int64)toRead > _size) {
			toRead = (uint32)(_size - _pos);
			hitEof = true;
		}

		uint32 bytesRead = 0;
		byte *dst = (byte *)dataPtr;
		while (bytesRead < toRead) {
			uint32 chunkIdx = (uint32)(_pos / (int64)kHttpChunkSize);
			uint32 inChunkOff = (uint32)(_pos % (int64)kHttpChunkSize);
			const HttpChunkSlot *slot = getHttpChunk(_url, _size, chunkIdx);
			if (!slot || inChunkOff >= slot->len) {
				_err = true;
				break;
			}
			uint32 avail = MIN<uint32>(slot->len - inChunkOff, toRead - bytesRead);
			memcpy(dst + bytesRead, slot->data + inChunkOff, avail);
			_pos += avail;
			bytesRead += avail;
		}
		if (hitEof && bytesRead == toRead)
			_eos = true;
		return bytesRead;
	}
};

} // namespace

bool HTTPFilesystemNode::getChildren(AbstractFSList &myList, ListMode mode, bool hidden) const {
	if (!_isValid) {
		return false;
	}
	assert(_isDirectory);
	if (_children->size() == 0) {
		// if we don't have a children list yet, we need to fetch it from the server
		debug(5, "HTTPFilesystemNode::getChildren Fetching Children: %s at %s", _path.c_str(), _url.c_str());
		Common::String url = _url + "/index.json";
		char *response = _httpFsFetchIndex(url.c_str());
		if (strcmp(response, "") == 0) {
			return false;
		}

		Common::JSONObject jsonObj = Common::JSON::parse(response)->asObject();
		// add dummy element so we know that we fetched the list
		_children->push_back(new HTTPFilesystemNode(_path, ".", _url, false, false, 0));
		for (typename Common::HashMap<Common::String, Common::JSONValue *>::iterator i = jsonObj.begin(); i != jsonObj.end(); ++i) {
			Common::String name = i->_key;
			bool isDir = false;
			int size = -1;
			Common::String baseUrl = _url + "/" + name;

			if (i->_value->isObject()) {
				isDir = true;
				if (i->_value->asObject().contains("baseUrl")) {
					debug(5, "HTTPFilesystemNode::directoryListedCallback - Directory with baseUrl %s", name.c_str());
					baseUrl = i->_value->asObject()["baseUrl"]->asString();
				}
			} else if (i->_value->isIntegerNumber()) {
				size = i->_value->asIntegerNumber();
			}
			HTTPFilesystemNode *file_node = new HTTPFilesystemNode(_path + "/" + name, name, baseUrl, true, isDir, size);
			_children->push_back(file_node);
		}
	}
	for (AbstractFSList::iterator i = (*_children).begin(); i != (*_children).end(); ++i) {
		HTTPFilesystemNode *node = (HTTPFilesystemNode *)*i;

		if (node->_isValid && (mode == Common::FSNode::kListAll ||
							   (mode == Common::FSNode::kListFilesOnly && !node->_isDirectory) ||
							   (mode == Common::FSNode::kListDirectoriesOnly && node->_isDirectory))) {
			// we need to copy node here as FSNode will take ownership of the pointer and destroy it after use
			HTTPFilesystemNode *file_node = new HTTPFilesystemNode(*node);
			myList.push_back(file_node);
		} else {
			debug(5, "HTTPFilesystemNode::getChildren - skipping %s", node->_path.c_str());
		}
	}
	return true;
}

AbstractFSNode *HTTPFilesystemNode::getParent() const {
	if (_path == "/")
		return 0; // The filesystem root has no parent

	const char *start = _path.c_str();
	const char *end = start + _path.size();

	// Strip of the last component. We make use of the fact that at this
	// point, _path is guaranteed to be normalized
	while (end > start && *(end - 1) != '/')
		end--;

	if (end == start) {
		return 0;
	}

	Common::String _parent_path = Common::normalizePath(Common::String(start, end), '/');
	FilesystemFactory *factory = g_system->getFilesystemFactory();
	return factory->makeFileNodePath(_parent_path);
}

Common::SeekableReadStream *HTTPFilesystemNode::createReadStream() {
	debug(5, "*HTTPFilesystemNode::createReadStream() %s (size %d) ", _path.c_str(), _size);
	if (!_isValid || _isDirectory || _size < 0)
		return 0;
	if (_size == 0)
		return new Common::MemoryReadStream(nullptr, 0, DisposeAfterUse::NO);

	// Stream large game files (>1 MiB) on demand via HTTP Range chunks so we never
	// buffer hundreds of megabytes in WASM MEMFS /.cache or JS heap.
	if (_path.hasPrefix("/data/games/") && _size > kHttpSmallFileLimit) {
		return new HTTPSeekableReadStream(_url, _size);
	}

	Common::String fsCachePath = Common::normalizePath("/.cache/" + _path, '/');
	POSIXFilesystemNode *cacheFile = new POSIXFilesystemNode(fsCachePath);
	if (!cacheFile->exists() && _size > 0) {
		byte *buffer = new byte[_size];
		bool success = _httpFsFetchFile(_url.c_str(), buffer, _size);
		if (success) {
			Common::DumpFile *_localFile = new Common::DumpFile();
			if (!_localFile->open(Common::Path(fsCachePath), true)) {
				error("Storage: unable to open file to download into");
				delete[] buffer;
				return 0;
			}
			debug(5, "HTTPFilesystemNode::createReadStream() file downloaded %s", _path.c_str());
			_localFile->write(buffer, _size);
			_localFile->close();
			delete[] buffer;
		} else {
			warning("Storage: unable to download file %s", _url.c_str());
			delete[] buffer;
			return 0;
		}
	}

	return PosixIoStream::makeFromPath(fsCachePath, StdioStream::WriteMode_Read);
}

Common::SeekableWriteStream *HTTPFilesystemNode::createWriteStream(bool atomic) {
	return 0;
}

bool HTTPFilesystemNode::createDirectory() {
	return false;
}
bool HTTPFilesystemNode::exists() const {
	return _isValid;
}

bool HTTPFilesystemNode::isReadable() const {
	return exists();
}

bool HTTPFilesystemNode::isWritable() const {
	return false;
}

#endif // #if defined(EMSCRIPTEN)

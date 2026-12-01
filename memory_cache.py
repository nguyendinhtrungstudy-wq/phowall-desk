"""Memory-bounded LRU for cached API payloads. The caller owns synchronization."""
from collections import OrderedDict
from sys import getsizeof


def _size(value, seen):
    marker = id(value)
    if marker in seen:
        return 0
    seen.add(marker)
    size = getsizeof(value)
    if isinstance(value, dict):
        return size + sum(_size(k, seen) + _size(v, seen) for k, v in value.items())
    if isinstance(value, (list, tuple, set)):
        return size + sum(_size(item, seen) for item in value)
    return size


class MemoryCache:
    def __init__(self, max_bytes, max_entries):
        self.max_bytes = max_bytes
        self.max_entries = max_entries
        self.bytes_used = 0
        self._entries = OrderedDict()

    def __contains__(self, key):
        return key in self._entries

    def __len__(self):
        return len(self._entries)

    def get(self, key):
        item = self._entries.get(key)
        if item is None:
            return None
        self._entries.move_to_end(key)
        return item[0]

    def __setitem__(self, key, value):
        # Include cache metadata and count each shared reference at most once
        # per entry. Values are treated as immutable once stored.
        size = _size((key, value), set()) + 192
        if size > self.max_bytes:
            return
        previous = self._entries.pop(key, None)
        if previous:
            self.bytes_used -= previous[1]
        self._entries[key] = (value, size)
        self.bytes_used += size
        while self.bytes_used > self.max_bytes or len(self._entries) > self.max_entries:
            _, (_, removed_size) = self._entries.popitem(last=False)
            self.bytes_used -= removed_size

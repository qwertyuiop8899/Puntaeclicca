
// --- punta&clicca hooks ---
// Expose the filesystem so the launcher can sync saves/config with the server.
Module["FS"] = FS;
// Let the launcher hold the start until the user presses "Play" (unlocks audio/fullscreen).
Module["addRunDependency"] = addRunDependency;
Module["removeRunDependency"] = removeRunDependency;

const path = require("path");
const fs = require("fs");

const gameMap = {};

function loadGames() {
  const jsonPaths = [
    path.join(__dirname, "../public/WB_Games.json"),
    path.join(__dirname, "../public/allProviderGame.json"),
    path.join(__dirname, "../../../frontend/public/allProviderGame.json"),
    path.join(__dirname, "../../../frontend/public/categoryGame.json"),
  ];

  for (const filePath of jsonPaths) {
    if (fs.existsSync(filePath)) {
      try {
        const raw = fs.readFileSync(filePath, "utf-8");
        const json = JSON.parse(raw);
        const dataList = Array.isArray(json) ? json : [json];
        for (const data of dataList) {
          if (data && typeof data === "object") {
            for (const [categoryName, gameList] of Object.entries(data)) {
              if (Array.isArray(gameList)) {
                for (const game of gameList) {
                  const uid = game["Game UID"] || game.game_uid || game.uid;
                  const name = game["Game Name"] || game.game_name || game.name;
                  if (uid && name) {
                    gameMap[uid] = {
                      game_name: name,
                      category_name: categoryName || game.provider || "Game Provider"
                    };
                  }
                }
              }
            }
          }
        }
      } catch (err) {
        console.error(`Error loading game data from ${filePath}:`, err);
      }
    }
  }
}

loadGames();

function findGameByUID(uid) {
  if (!uid) return null;
  return gameMap[uid] || null;
}

module.exports = {
  findGameByUID,
  gameMap
};
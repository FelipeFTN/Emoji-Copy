#!/usr/bin/env python3

import sqlite3

# Constants follow
# See parser.py constant "DB_PATH" for path to SQLite database

# SQL query to create table
CREATE_TBL = """
CREATE TABLE IF NOT EXISTS emojis(
    unicode VARCHAR(255) PRIMARY KEY,
    description VARCHAR(255),
    skin_tone VARCHAR(255),
    emoji_group VARCHAR(255),
    clicked_times NUMBER default 0,
    name VARCHAR(255),
    keywords VARCHAR(255)
)
"""

# SQL query to insert/replace/update emoji in table
INSERT_TBL = """
REPLACE INTO emojis
    (unicode, description, skin_tone, emoji_group, clicked_times, name, keywords)
VALUES (?, ?, ?, ?, 0, ?, ?)
"""

# Indexes for the queries the extension runs on every category open
CREATE_INDEXES = """
CREATE INDEX IF NOT EXISTS idx_emojis_group ON emojis(emoji_group);
"""

# SQL query to get all entries from table
GETALL_TBL = """
SELECT * FROM emojis
"""

# SQL query to count number of rows in table
COUNT_TBL = """
SELECT COUNT(1) FROM emojis
"""

# SQL query to delete table
DROP_TBL = """
DROP TABLE IF EXISTS emojis
"""

# SQL query to enable full auto vacuum
ENABLE_FULL_AUTO_VACUUM = """
PRAGMA auto_vacuum=FULL
"""

# SQL query to vacuum database
VACUUM = """
VACUUM
"""


class SQLite:
    def __init__(self, database):
        self.database = database
        self.conn = sqlite3.connect(self.database)
        self.cur = self.conn.cursor()

    def create_table(self):
        self.cur.execute(CREATE_TBL)
        self.cur.executescript(CREATE_INDEXES)
        self.conn.commit()

    def insert_or_update(self, item):
        self.cur.execute(INSERT_TBL, item)
        self.conn.commit()

    def insert_many(self, items):
        self.cur.executemany(INSERT_TBL, items)
        self.conn.commit()

    def get_many(self, num):
        self.cur.execute(GETALL_TBL)
        return self.cur.fetchmany(num)

    def get_count(self):
        self.cur.execute(COUNT_TBL)
        return self.cur.fetchone()[0]

    def drop_table(self):
        self.cur.execute(DROP_TBL)

    def vacuum(self):
        self.cur.execute(ENABLE_FULL_AUTO_VACUUM)
        self.cur.execute(VACUUM)

    def close(self):
        self.conn.close()

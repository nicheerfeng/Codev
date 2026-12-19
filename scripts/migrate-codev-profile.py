"""One-off Windows profile migration. Preview by default; never modify a source profile."""
import argparse
import ctypes
import json
import os
import re
import shutil
import sqlite3
import stat
import tempfile
from contextlib import closing
from datetime import datetime
from pathlib import Path


DB = 'codev.sqlite3'
LEGACY = re.compile(r'app\.[a-z0-9_-]+\.codev(?:\.portable)?', re.I)


def linked(path):
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, 'st_file_attributes', 0) & 0x400)


def profiles(roaming, local):
    config = Path(__file__).resolve().parents[1] / 'src-tauri'
    targets = {}
    for suffix in ('', '.portable'):
        name = f'tauri{suffix}.conf.json'
        target = json.loads((config / name).read_text(encoding='utf-8'))['identifier']
        sources = [d for d in roaming.iterdir() if d.name.casefold() != target.casefold()
                   and LEGACY.fullmatch(d.name)
                   and d.name.lower().endswith('.portable') == bool(suffix)
                   and not linked(d) and (d / DB).is_file()]
        if len(sources) > 1:
            raise ValueError(f'多个旧目录对应 {target}，请先确认来源。')
        if sources:
            for parent in (roaming, local):
                source = parent / sources[0].name
                if source.is_dir():
                    if linked(source):
                        raise ValueError(f'不迁移联接目录：{source}')
                    targets[source] = parent / target
    return targets


def rebase(value, targets):
    # Compare complete path components, not substrings in notes, prompts or project names.
    if not isinstance(value, str):
        return value
    path = value.replace('\\', '/')
    for source, target in targets.items():
        prefix = source.as_posix()
        if path[:len(prefix)].lower() == prefix.lower() and path[len(prefix):len(prefix)+1] in ('', '/'):
            return target.as_posix() + path[len(prefix):]
    return value


def update_database(path, targets):
    with closing(sqlite3.connect(path.as_uri() + '?mode=rw', uri=True)) as db, db:
        for table, field in [('host_workspaces', 'cwd'), ('host_sessions', 'nativeSessionPath')]:
            for key, body in db.execute(f'SELECT id, body FROM {table}').fetchall():
                record = json.loads(body)
                old = record.get(field)
                new = rebase(old, targets)
                if new == old:
                    continue
                record[field] = new
                db.execute(f'UPDATE {table} SET body=? WHERE id=?', (json.dumps(record, ensure_ascii=False), key))
                if field == 'cwd':
                    db.execute('UPDATE host_workspaces SET cwd=? WHERE id=?', (new, key))
        for (old,) in db.execute('SELECT path FROM agent_usage_cursors').fetchall():
            new = rebase(old, targets)
            if old != new:
                db.execute('UPDATE agent_usage_cursors SET path=? WHERE path=?', (new, old))
        if db.execute('PRAGMA quick_check').fetchone() != ('ok',):
            raise ValueError('迁移副本的 SQLite 完整性检查失败')


def update_session_header(path, targets):
    # Only managed JSONL headers may be rewritten. Leave message bytes intact.
    with path.open('rb') as src:
        line = src.readline(65536)
        if not line.endswith(b'\n'):
            return
        header = json.loads(line)
        if header.get('type') != 'session':
            return
        old = header.get('cwd')
        new = rebase(old, targets)
        if old == new:
            return
        header['cwd'] = new
        tmp = path.with_suffix('.jsonl.migrating')
        with tmp.open('xb') as dst:
            dst.write(json.dumps(header, ensure_ascii=False).encode() + b'\n')
            shutil.copyfileobj(src, dst)
    tmp.replace(path)


def copy_profile(source, staged, targets):
    def ignore(directory, names):
        # Never traverse external Antigravity provider junctions. Codev recreates its shared links.
        excluded = {n for n in names if linked(Path(directory) / n)}
        if Path(directory) == source:
            excluded.update({'logs', DB + '-shm'})
        return excluded

    shutil.copytree(source, staged, ignore=ignore)
    if (staged / DB).is_file():
        update_database(staged / DB, targets)
        for file in (staged / 'agent-runtimes/pi-rust/sessions').glob('*/*.jsonl'):
            update_session_header(file, targets)
        for file in (staged / 'review-pi-sessions').glob('*/*.jsonl'):
            update_session_header(file, targets)


def require_offline(targets, backup_current):
    for directory in (*targets, *targets.values()):
        name = directory.name
        if ctypes.windll.user32.FindWindowW(name + '-sic', name + '-siw'):
            raise ValueError('请先从托盘退出安装版、便携版及开发窗口。')
    for target in targets.values():
        if os.path.lexists(target) and (not backup_current or linked(target) or not target.is_dir()):
            raise ValueError(f'目标已存在：{target}。默认不覆盖；可用 --backup-current 先移至备份目录。')


def migrate(targets, backup_current=False):
    require_offline(targets, backup_current)
    published = []
    backups = {}
    staged = {}
    try:
        for source, target in targets.items():
            stage = Path(tempfile.mkdtemp(prefix='.codev-migration-', dir=target.parent))
            staged[target] = stage
            copy_profile(source, stage / 'profile', targets)
        require_offline(targets, backup_current)
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
        for target, stage in staged.items():
            if backup_current and target.exists():
                backup = target.with_name(f'{target.name}.backup-{stamp}')
                target.rename(backup)
                backups[target] = backup
                print(f'已备份新环境：{backup}')
            (stage / 'profile').rename(target)  # Windows refuses to replace an existing destination.
            published.append(target)
    except Exception:
        for target in reversed(published):
            target.rename(staged[target] / 'profile')
        for target, backup in backups.items():
            backup.rename(target)
        raise
    finally:
        for stage in staged.values():
            shutil.rmtree(stage)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='在所有 Codev 实例退出后复制旧配置')
    parser.add_argument('--backup-current', action='store_true', help='将已存在的新环境目录移至时间戳备份，不合并')
    args = parser.parse_args()
    if os.name != 'nt':
        parser.error('此工具仅用于 Windows。')
    targets = profiles(Path(os.environ['APPDATA']), Path(os.environ['LOCALAPPDATA']))
    if not targets:
        print('没有找到需要迁移的 Codev 数据目录。')
        return
    for source, target in targets.items():
        print(f'{source} -> {target}' + ('（目标已存在）' if target.exists() else ''))
    if not args.apply:
        print('仅预览，未写入文件。完整退出 Codev 后可加 --apply 迁移。')
        return
    migrate(targets, args.backup_current)
    print('迁移完成。旧目录原样保留，请核对新版本的数据。')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, sqlite3.Error) as error:
        raise SystemExit(f'迁移停止：{error}') from error

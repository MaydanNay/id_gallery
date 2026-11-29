import fs from 'node:fs/promises'
import path from 'node:path'
import { Router } from 'express'
import multer from 'multer'
import { requireAuth } from './auth.js'
import { UPLOAD_ROOT } from './media.js'
import { isAllowedType, storedName } from './uploadName.js'

/** Загрузка файлов из админки: фото (до 20 МБ) и документы PDF (до 50 МБ) */
const MAX_FILE = 50 * 1024 * 1024
const IMAGE_LIMIT = 20 * 1024 * 1024

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_ROOT),
    filename: (_req, file, cb) => cb(null, storedName('admin', file.mimetype)),
  }),
  limits: { fileSize: MAX_FILE, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (isAllowedType(file.mimetype, ['image', 'pdf'])) cb(null, true)
    else
      cb(Object.assign(new Error('Можно загружать фото (JPG, PNG, WebP) или PDF'), { status: 400 }))
  },
})

const router = Router()

router.post('/', requireAuth, (req, res, next) => {
  upload.single('file')(req, res, async (err: unknown) => {
    if (err) {
      /* лимит размера и лишние поля — ошибка запроса (4xx), а не сбой сервера */
      if (err instanceof multer.MulterError) {
        const message =
          err.code === 'LIMIT_FILE_SIZE' ? 'Файл больше 50 МБ' : 'Не удалось принять файл'
        next(Object.assign(new Error(message), { status: 400 }))
        return
      }
      next(err)
      return
    }
    try {
      const file = req.file
      if (!file) {
        res.status(400).json({ error: 'Файл не получен' })
        return
      }
      if (file.mimetype.startsWith('image/') && file.size > IMAGE_LIMIT) {
        /* уже записанный на диск файл не оставляем */
        await fs.unlink(file.path).catch(() => {})
        res.status(400).json({ error: 'Фото больше 20 МБ' })
        return
      }
      res.json({
        url: `/uploads/${path.basename(file.filename)}`,
        name: file.originalname,
        mime: file.mimetype,
      })
    } catch (error) {
      next(error)
    }
  })
})

export default router

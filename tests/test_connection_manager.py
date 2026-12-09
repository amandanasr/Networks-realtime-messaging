
import unittest
from unittest.mock import AsyncMock

from server.connection_manager import ConnectionManager


class TestConnectionManager(unittest.IsolatedAsyncioTestCase):

    async def asyncSetUp(self):
        self.manager = ConnectionManager()

    async def test_connect_user(self):
        websocket = AsyncMock()

        await self.manager.connect("Lina", websocket)

        websocket.accept.assert_awaited_once()
        self.assertTrue(self.manager.is_connected("Lina"))

    async def test_connect_multiple_users(self):
        user1 = AsyncMock()
        user2 = AsyncMock()
        user3 = AsyncMock()

        await self.manager.connect("Lina", user1)
        await self.manager.connect("Ahmed", user2)
        await self.manager.connect("Sara", user3)

        self.assertEqual(
            set(self.manager.get_active_users()),
            {"Lina", "Ahmed", "Sara"}
        )

    async def test_disconnect_user(self):
        websocket = AsyncMock()

        await self.manager.connect("Lina", websocket)
        await self.manager.disconnect("Lina", websocket)

        self.assertFalse(self.manager.is_connected("Lina"))

    async def test_disconnect_does_not_affect_other_users(self):
        user1 = AsyncMock()
        user2 = AsyncMock()

        await self.manager.connect("Lina", user1)
        await self.manager.connect("Ahmed", user2)

        await self.manager.disconnect("Lina", user1)

        self.assertFalse(self.manager.is_connected("Lina"))
        self.assertTrue(self.manager.is_connected("Ahmed"))

    async def test_send_personal_message(self):
        websocket = AsyncMock()
        message = {"text": "Hello Ahmed"}

        await self.manager.connect("Ahmed", websocket)

        result = await self.manager.send_personal_message(
            "Ahmed", message
        )

        self.assertTrue(result)
        websocket.send_json.assert_awaited_once_with(message)

    async def test_send_message_to_offline_user(self):
        result = await self.manager.send_personal_message(
            "Ahmed", {"text": "Hello"}
        )

        self.assertFalse(result)


if __name__ == "__main__":
    unittest.main()
